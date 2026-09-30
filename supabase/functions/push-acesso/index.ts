/**
 * ============================================================================
 *  push-acesso — Edge Function (Supabase) do Projeto Bíblia
 *
 *  Envia a NOTIFICAÇÃO PADRÃO do celular (Web Push / FCM do Google) quando um
 *  aparelho novo pede acesso ao app. Quem chama é o próprio BANCO (trigger em
 *  `acessos`), via pg_net, com o segredo compartilhado `PUSH_SEGREDO`.
 *
 *  Secrets esperados no projeto (Edge Functions → Secrets):
 *    VAPID_PUBLIC · VAPID_PRIVATE · VAPID_SUBJECT · PUSH_SEGREDO
 *    (SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY são injetados pela plataforma)
 *
 *  Corpo (JSON): { titulo?: string, mensagem?: string, device?: string }
 *    • device    → envia só para aquele aparelho (teste do painel);
 *    • sem device → envia para todos (novo pedido de acesso).
 *
 *  Depois de enviar, atualiza `push_inscricoes` (ultimo_envio/ultimo_ok/falhas)
 *  para o painel mostrar quais celulares estão recebendo — e apaga a inscrição
 *  quando o serviço de push responde 404/410 (aparelho que não existe mais).
 * ============================================================================
 */
import webpush from 'npm:web-push@3.6.7';

const URL_PROJETO = Deno.env.get('SUPABASE_URL') ?? '';
const CHAVE_SERVICO = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const VAPID_PUBLIC = Deno.env.get('VAPID_PUBLIC') ?? '';
const VAPID_PRIVATE = Deno.env.get('VAPID_PRIVATE') ?? '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:portaria@example.com';
const SEGREDO = Deno.env.get('PUSH_SEGREDO') ?? '';

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

const cabecalhosServico = () => ({
  apikey: CHAVE_SERVICO,
  Authorization: `Bearer ${CHAVE_SERVICO}`,
  'Content-Type': 'application/json',
});

/** Inscrições salvas (todas ou de um aparelho). */
async function listarInscricoes(device) {
  const filtro = device ? `&device=eq.${encodeURIComponent(device)}` : '';
  const resp = await fetch(
    `${URL_PROJETO}/rest/v1/push_inscricoes?select=device,endpoint,p256dh,auth,falhas${filtro}`,
    { headers: cabecalhosServico() },
  );
  if (!resp.ok) throw new Error(`falha ao listar inscricoes (${resp.status})`);
  return await resp.json();
}

/** Marca o resultado do envio na inscrição (ou apaga a inscrição morta). */
async function marcar(device, ok, apagar = false) {
  const alvo = `${URL_PROJETO}/rest/v1/push_inscricoes?device=eq.${encodeURIComponent(device)}`;
  if (apagar) {
    await fetch(alvo, { method: 'DELETE', headers: cabecalhosServico() });
    return;
  }
  const atual = await fetch(`${alvo}&select=falhas`, { headers: cabecalhosServico() })
    .then((r) => r.json())
    .catch(() => []);
  const falhas = Number(Array.isArray(atual) ? atual[0]?.falhas : 0) || 0;
  await fetch(alvo, {
    method: 'PATCH',
    headers: cabecalhosServico(),
    body: JSON.stringify(
      ok
        ? { ultimo_envio: new Date().toISOString(), ultimo_ok: true, falhas: 0 }
        : { ultimo_envio: new Date().toISOString(), ultimo_ok: false, falhas: falhas + 1 },
    ),
  });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('use POST', { status: 405 });
  if (!SEGREDO || req.headers.get('x-segredo') !== SEGREDO) {
    return new Response('nao autorizado', { status: 401 });
  }

  const corpo = await req.json().catch(() => ({}));
  const titulo = typeof corpo.titulo === 'string' && corpo.titulo ? corpo.titulo : 'Bíblia ARC — portaria';
  const mensagem = typeof corpo.mensagem === 'string' && corpo.mensagem
    ? corpo.mensagem
    : 'Alguém pedindo acesso ao app';
  const device = typeof corpo.device === 'string' && corpo.device ? corpo.device : null;

  let inscricoes;
  try {
    inscricoes = await listarInscricoes(device);
  } catch (erro) {
    return Response.json({ erro: String(erro) }, { status: 500 });
  }
  if (!Array.isArray(inscricoes) || !inscricoes.length) {
    return Response.json({ enviados: [], aviso: 'nenhum aparelho inscrito' });
  }

  const payload = JSON.stringify({ title: titulo, body: mensagem, url: '/painel' });
  const enviados = [];

  for (const inscricao of inscricoes) {
    try {
      await webpush.sendNotification(
        { endpoint: inscricao.endpoint, keys: { p256dh: inscricao.p256dh, auth: inscricao.auth } },
        payload,
        { TTL: 3600, urgency: 'high' },
      );
      await marcar(inscricao.device, true);
      enviados.push({ device: inscricao.device, ok: true });
    } catch (erro) {
      const status = Number(erro?.statusCode) || 0;
      const morta = status === 404 || status === 410;
      await marcar(inscricao.device, false, morta);
      enviados.push({ device: inscricao.device, ok: false, status, removida: morta });
    }
  }

  return Response.json({ enviados });
});
