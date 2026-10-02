/**
 * ============================================================================
 *  enviar-push.mjs — envia a notificação PADRÃO do celular (Web Push/VAPID)
 *
 *  Roda no GitHub Actions (gratuito), acionado pelo banco quando um aparelho
 *  novo pede acesso (ou pelo botão “Testar” do painel).
 *
 *  SEM DEPENDÊNCIAS: VAPID (RFC 8292) + aes128gcm (RFC 8188/RFC 8291)
 *  implementados com `node:crypto` — o workflow não instala nada e a
 *  notificação sai em poucos segundos.
 *
 *  Variáveis (secrets do repositório + dispatch):
 *    VAPID_PUBLIC · VAPID_PRIVATE · VAPID_SUBJECT
 *    SUPABASE_URL · SUPABASE_SECRET_KEY
 *    TITULO · MENSAGEM · DEVICE (vazio = todos os inscritos)
 *
 *  Marca o resultado em `push_inscricoes` (último envio ✅/❌) e apaga a
 *  inscrição quando o serviço responde 404/410 (aparelho que não existe mais).
 * ============================================================================
 */
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const b64u = (valor) => Buffer.from(valor).toString('base64url');
const deB64u = (texto) => Buffer.from(String(texto || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/** Ponto público (65 bytes: 0x04‖x‖y) → JWK público. */
function jwkPublico(ponto) {
  return {
    kty: 'EC',
    crv: 'P-256',
    x: ponto.subarray(1, 33).toString('base64url'),
    y: ponto.subarray(33, 65).toString('base64url'),
  };
}

/** Chave privada VAPID (base64url) + pública → JWK privado completo. */
function jwkPrivado(privada, publica) {
  return { ...jwkPublico(deB64u(publica)), d: String(privada) };
}

/** Cabeçalho Authorization VAPID (JWT ES256) para o endpoint da inscrição. */
export function vapidPara(endpoint, { publica, privada, assunto }) {
  const agora = Math.floor(Date.now() / 1000);
  const entrada = `${b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64u(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: agora + 12 * 3600,
    sub: assunto,
  }))}`;
  const chave = crypto.createPrivateKey({ key: jwkPrivado(privada, publica), format: 'jwk' });
  const assinatura = crypto.sign('sha256', Buffer.from(entrada), { key: chave, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${entrada}.${b64u(assinatura)}, k=${publica}`;
}

/** Corpo cifrado (aes128gcm) da notificação — RFC 8188 + RFC 8291. */
export function cifrar(payload, inscricao) {
  const receptor = deB64u(inscricao.keys.p256dh);
  const authSecreto = deB64u(inscricao.keys.auth);
  const efemera = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const efemeraPublica = efemera.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65);

  const compartilhado = crypto.diffieHellman({
    privateKey: efemera.privateKey,
    publicKey: crypto.createPublicKey({ key: jwkPublico(receptor), format: 'jwk' }),
  });

  const sal = crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync(
    'sha256',
    compartilhado,
    authSecreto,
    Buffer.concat([Buffer.from('WebPush: info\0'), receptor, efemeraPublica]),
    32,
  ));
  const prk = Buffer.from(crypto.hkdfSync(
    'sha256', ikm, sal, Buffer.from('Content-Encoding: aes128gcm\0'), 32,
  ));
  const nonce = Buffer.from(crypto.hkdfSync(
    'sha256', ikm, sal, Buffer.from('Content-Encoding: nonce\0'), 12,
  ));

  const cifrador = crypto.createCipheriv('aes-128-gcm', prk.subarray(0, 16), nonce);
  const corpo = Buffer.concat([
    cifrador.update(Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])])), // último registro
    cifrador.final(),
    cifrador.getAuthTag(),
  ]);
  // cabeçalho aes128gcm: salt(16) ‖ rs(4 = 4096) ‖ idlen(1 = 65) ‖ keyid(65 = remetente)
  const cabecalho = Buffer.concat([sal, Buffer.from([0, 0, 16, 0]), Buffer.from([65]), efemeraPublica]);
  return Buffer.concat([cabecalho, corpo]);
}

/** Envia uma notificação para uma inscrição. Devolve o status HTTP do serviço. */
export async function enviar(payload, inscricao, vapid) {
  const resposta = await fetch(inscricao.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidPara(inscricao.endpoint, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '3600',
      Urgency: 'high',
    },
    body: cifrar(payload, inscricao),
  });
  if (!resposta.ok) {
    const erro = new Error(`push recusado (${resposta.status})`);
    erro.statusCode = resposta.status;
    throw erro;
  }
  return resposta.status;
}

// ---------------------------------------------------------------------------
// Execução no GitHub Actions: lista as inscrições no Supabase e envia.
// ---------------------------------------------------------------------------
async function principal() {
  const urlProjeto = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const chave = process.env.SUPABASE_SECRET_KEY || '';
  const titulo = process.env.TITULO || 'Bíblia ARC — portaria';
  const mensagem = process.env.MENSAGEM || 'Alguém pedindo acesso ao app';
  const device = (process.env.DEVICE || '').trim();

  if (!urlProjeto || !chave || !process.env.VAPID_PUBLIC || !process.env.VAPID_PRIVATE) {
    console.error('faltam variáveis (VAPID_* / SUPABASE_*) — confira os secrets do repositório');
    process.exit(1);
  }

  const cabecalhos = {
    apikey: chave,
    Authorization: `Bearer ${chave}`,
    'Content-Type': 'application/json',
  };
  const base = `${urlProjeto}/rest/v1/push_inscricoes`;
  const filtro = device ? `&device=eq.${encodeURIComponent(device)}` : '';

  const resposta = await fetch(`${base}?select=device,endpoint,p256dh,auth,falhas${filtro}`, {
    headers: cabecalhos,
  });
  if (!resposta.ok) {
    console.error(`falha ao listar inscrições: ${resposta.status} ${await resposta.text()}`);
    process.exit(1);
  }
  const inscricoes = await resposta.json();
  console.log(`inscrições encontradas: ${inscricoes.length}`);
  if (!inscricoes.length) return;

  // ⚠️ `/#/painel` (com hash) e NÃO `/painel`: o endereço “limpo” é uma PÁGINA
  // diferente do app raiz, e o histórico ficava com dois documentos — ao esgotar
  // as entradas internas, o “voltar” do navegador saía para o outro documento e
  // o app “fechava” (itens 85–89 do README). Com hash, tudo fica num documento
  // só. (`/painel` sem hash continua abrindo o painel, mas o app normaliza o
  // endereço ao abrir.)
  const payload = JSON.stringify({ title: titulo, body: mensagem, url: '/#/painel' });
  const vapid = {
    publica: process.env.VAPID_PUBLIC,
    privada: process.env.VAPID_PRIVATE,
    assunto: process.env.VAPID_SUBJECT || 'mailto:portaria@example.com',
  };
  const agora = () => new Date().toISOString();

  let enviados = 0;
  let falhas = 0;

  for (const inscricao of inscricoes) {
    const alvo = `${base}?device=eq.${encodeURIComponent(inscricao.device)}`;
    try {
      // A linha do banco tem p256dh/auth no nível de cima; o envio espera keys.*
      await enviar(
        payload,
        { endpoint: inscricao.endpoint, keys: { p256dh: inscricao.p256dh, auth: inscricao.auth } },
        vapid,
      );
      await fetch(alvo, {
        method: 'PATCH',
        headers: cabecalhos,
        body: JSON.stringify({ ultimo_envio: agora(), ultimo_ok: true, falhas: 0 }),
      });
      enviados += 1;
      console.log(`ok   ${inscricao.device}`);
    } catch (erro) {
      const status = Number(erro?.statusCode) || 0;
      const morta = status === 404 || status === 410;
      await fetch(alvo, {
        method: morta ? 'DELETE' : 'PATCH',
        headers: cabecalhos,
        body: morta
          ? undefined
          : JSON.stringify({
            ultimo_envio: agora(),
            ultimo_ok: false,
            falhas: (Number(inscricao.falhas) || 0) + 1,
          }),
      });
      falhas += 1;
      const detalhe = erro?.message || String(erro);
      const causa = erro?.cause?.message ? ` · causa: ${erro.cause.message}` : '';
      console.log(`erro ${inscricao.device} (${status}) ${detalhe}${causa}${morta ? ' — inscrição removida' : ''}`);
    }
  }

  console.log(`enviados: ${enviados} · falhas: ${falhas}`);
}

// Só executa quando chamado direto (o teste local importa as funções acima).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((erro) => {
    console.error('falha no envio:', erro);
    process.exit(1);
  });
}

