/**
 * ============================================================================
 *  enviar-push.mjs — envia a notificação PADRÃO do celular (Web Push/VAPID)
 *
 *  Roda no GitHub Actions (gratuito), acionado pelo banco quando um aparelho
 *  novo pede acesso (ou pelo botão “Testar” do painel). Quem entrega ao
 *  aparelho é o FCM do Google (Android) / serviço da Apple (iPhone).
 *
 *  Variáveis (vêm dos secrets do repositório + do dispatch):
 *    VAPID_PUBLIC · VAPID_PRIVATE · VAPID_SUBJECT
 *    SUPABASE_URL · SUPABASE_SECRET_KEY
 *    TITULO · MENSAGEM · DEVICE (vazio = todos os inscritos)
 *
 *  Marca o resultado em `push_inscricoes` (último envio ✅/❌) e apaga a
 *  inscrição quando o serviço responde 404/410 (aparelho que não existe mais).
 * ============================================================================
 */
import webpush from 'web-push';

const URL_PROJETO = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const CHAVE = process.env.SUPABASE_SECRET_KEY || '';
const titulo = process.env.TITULO || 'Bíblia ARC — portaria';
const mensagem = process.env.MENSAGEM || 'Alguém pedindo acesso ao app';
const device = (process.env.DEVICE || '').trim();

if (!URL_PROJETO || !CHAVE || !process.env.VAPID_PUBLIC || !process.env.VAPID_PRIVATE) {
  console.error('faltam variáveis (VAPID_* / SUPABASE_*) — confira os secrets do repositório');
  process.exit(1);
}

webpush.setVapidDetails(
  process.env.VAPID_SUBJECT || 'mailto:portaria@example.com',
  process.env.VAPID_PUBLIC,
  process.env.VAPID_PRIVATE,
);

const cabecalhos = {
  apikey: CHAVE,
  Authorization: `Bearer ${CHAVE}`,
  'Content-Type': 'application/json',
};
const base = `${URL_PROJETO}/rest/v1/push_inscricoes`;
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
if (!inscricoes.length) process.exit(0);

const payload = JSON.stringify({ title: titulo, body: mensagem, url: '/painel' });
let enviados = 0;
let falhas = 0;

for (const inscricao of inscricoes) {
  const alvo = `${base}?device=eq.${encodeURIComponent(inscricao.device)}`;
  try {
    await webpush.sendNotification(
      { endpoint: inscricao.endpoint, keys: { p256dh: inscricao.p256dh, auth: inscricao.auth } },
      payload,
      { TTL: 3600, urgency: 'high' },
    );
    await fetch(alvo, {
      method: 'PATCH',
      headers: cabecalhos,
      body: JSON.stringify({ ultimo_envio: new Date().toISOString(), ultimo_ok: true, falhas: 0 }),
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
          ultimo_envio: new Date().toISOString(),
          ultimo_ok: false,
          falhas: (Number(inscricao.falhas) || 0) + 1,
        }),
    });
    falhas += 1;
    console.log(`erro ${inscricao.device} (${status})${morta ? ' — inscrição removida' : ''}`);
  }
}

console.log(`enviados: ${enviados} · falhas: ${falhas}`);
