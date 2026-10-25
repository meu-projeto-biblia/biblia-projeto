/**
 * ============================================================================
 *  limpeza-perfis.mjs — aviso e limpeza de perfis inativos (GitHub Actions)
 *
 *  Roda 1x por dia, de graça, no GitHub Actions:
 *    1. lê `rpc_limpeza_avisar` (perfis com 75+ dias sem acesso e com
 *       inscrição de Web Push, ainda sem aviso enviado);
 *    2. envia o aviso e marca `perfis.aviso_em` só quando pelo menos um
 *       aparelho recebeu;
 *    3. lê `rpc_limpeza_executar`, que apaga os perfis com 3 meses sem acesso
 *       — progresso, favoritos, Palavras, inscrições e código. Perfis com
 *       inscrição de aviso só são apagados depois de um envio bem-sucedido.
 *
 *  Segurança: usa a chave SECRETA do Supabase (nunca vai ao navegador) e as
 *  RPCs de limpeza só existem para `service_role`. O log não imprime endpoint
 *  nem chaves das inscrições.
 *
 *  Variáveis: SUPABASE_URL, SUPABASE_SECRET_KEY, VAPID_PUBLIC, VAPID_PRIVATE,
 *  VAPID_SUBJECT (opcional). `--dry-run` só consulta, não envia nem apaga.
 * ============================================================================
 */
import { enviar } from './enviar-push.mjs';

const dryRun = process.argv.includes('--dry-run');
const urlProjeto = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const chave = process.env.SUPABASE_SECRET_KEY || '';
const vapid = {
  publica: process.env.VAPID_PUBLIC || '',
  privada: process.env.VAPID_PRIVATE || '',
  assunto: process.env.VAPID_SUBJECT || 'mailto:portaria@example.com',
};

if (!urlProjeto || !chave) {
  console.error('faltam SUPABASE_URL / SUPABASE_SECRET_KEY — confira os secrets do repositório');
  process.exit(1);
}
if (!dryRun && (!vapid.publica || !vapid.privada)) {
  console.error('faltam VAPID_PUBLIC / VAPID_PRIVATE — sem isso o aviso não pode ser enviado');
  process.exit(1);
}

const cabecalhos = {
  apikey: chave,
  Authorization: `Bearer ${chave}`,
  'Content-Type': 'application/json',
};

async function rpc(nome, corpo = {}) {
  const resposta = await fetch(`${urlProjeto}/rest/v1/rpc/${nome}`, {
    method: 'POST',
    headers: cabecalhos,
    body: JSON.stringify(corpo),
  });
  const texto = await resposta.text();
  if (!resposta.ok) {
    throw new Error(`RPC ${nome} falhou (${resposta.status}): ${texto.slice(0, 240)}`);
  }
  if (!texto) return null;
  try {
    return JSON.parse(texto);
  } catch {
    return texto;
  }
}

async function marcarInscricao(device, ok) {
  await fetch(
    `${urlProjeto}/rest/v1/avisos_inscricoes?device=eq.${encodeURIComponent(device)}`,
    {
      method: 'PATCH',
      headers: { ...cabecalhos, Prefer: 'return=minimal' },
      body: JSON.stringify({
        ultimo_envio: new Date().toISOString(),
        ultimo_ok: ok,
      }),
    },
  ).catch(() => null);
}

async function removerInscricao(device) {
  await fetch(
    `${urlProjeto}/rest/v1/avisos_inscricoes?device=eq.${encodeURIComponent(device)}`,
    {
      method: 'DELETE',
      headers: { ...cabecalhos, Prefer: 'return=minimal' },
    },
  ).catch(() => null);
}

function corpoDoAviso(dias) {
  const prazo = dias <= 0 ? 'hoje' : dias === 1 ? 'em 1 dia' : `em ${dias} dias`;
  return JSON.stringify({
    title: 'Bíblia ARC — seu perfil será apagado',
    body: `Seu progresso, favoritos, Palavras e código serão apagados ${prazo} por inatividade. Abra o app para manter seu perfil.`,
    url: '/',
    tag: 'biblia-limpeza',
  });
}

async function principal() {
  const avisos = await rpc('rpc_limpeza_avisar');
  const linhas = Array.isArray(avisos) ? avisos : [];
  console.log(`perfis com aviso pendente: ${new Set(linhas.map((a) => a.user_id)).size} (${linhas.length} inscrições)`);

  if (dryRun) {
    console.log('DRY-RUN: nenhum push enviado e nenhum perfil apagado.');
    return;
  }

  const grupos = new Map();
  for (const linha of linhas) {
    if (!linha?.user_id) continue;
    if (!grupos.has(linha.user_id)) {
      grupos.set(linha.user_id, {
        dias: Number(linha.dias_restantes) || 0,
        inscricoes: [],
      });
    }
    grupos.get(linha.user_id).inscricoes.push(linha);
  }

  let avisosEnviados = 0;
  let avisosFalhos = 0;

  for (const [userId, grupo] of grupos) {
    let algumOk = false;
    for (const inscricao of grupo.inscricoes) {
      try {
        await enviar(
          corpoDoAviso(grupo.dias),
          {
            endpoint: inscricao.endpoint,
            keys: { p256dh: inscricao.p256dh, auth: inscricao.auth },
          },
          vapid,
        );
        algumOk = true;
        avisosEnviados += 1;
        await marcarInscricao(inscricao.device, true);
      } catch (erro) {
        avisosFalhos += 1;
        const status = Number(erro?.statusCode) || 0;
        const morta = status === 404 || status === 410;
        if (morta) await removerInscricao(inscricao.device);
        else await marcarInscricao(inscricao.device, false);
        console.log(`aviso falhou (${status || 'rede'})${morta ? ' — inscrição removida' : ''}`);
      }
    }

    if (algumOk) {
      const marcou = await rpc('rpc_limpeza_marcar_aviso', { p_user_id: userId });
      if (marcou !== true) {
        console.log('perfil foi acessado durante o envio — aviso cancelado');
      }
    }
  }

  console.log(`avisos enviados: ${avisosEnviados} · falhas: ${avisosFalhos}`);

  const limpeza = await rpc('rpc_limpeza_executar');
  const resultado = Array.isArray(limpeza) ? limpeza[0] : limpeza;
  console.log('limpeza:', JSON.stringify(resultado || {}));
}

principal().catch((erro) => {
  console.error('falha na limpeza:', erro?.message || erro);
  process.exit(1);
});
