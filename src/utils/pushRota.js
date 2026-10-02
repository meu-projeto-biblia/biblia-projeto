/**
 * ============================================================================
 *  pushRota.js — “para onde a notificação leva” (SEM DOM: dá para testar)
 *
 *  Regra: a notificação da portaria (“novo pedido de acesso”) leva ao **painel**
 *  — é lá que o dono aprova o aparelho. O payload do push manda `url: '/painel'`
 *  (`scripts/enviar-push.mjs`), mas o campo pode vir de várias formas (caminho
 *  limpo `/painel`, rota interna `#/painel`, URL completa ou até vazio), então a
 *  decisão fica aqui, pura e testada.
 *
 *  Por que existe separado: o clique na notificação tem DOIS caminhos —
 *  app fechado (o Service Worker abre a janela na URL) e app aberto (o SW avisa
 *  o app, que navega sem recarregar). Os dois precisam concordar sobre o
 *  destino; ter uma função só evita “um leva para um lado, o outro para o
 *  outro”.
 * ============================================================================
 */

/** Sem URL no payload, a notificação é da portaria → painel. */
export const ROTA_PADRAO_DO_PUSH = '#/painel';

/**
 * Converte o `data.url` da notificação na rota interna (hash) do app.
 * @param {string} url
 * @returns {string} rota interna, ex.: '#/painel'
 */
export function rotaDoPush(url) {
  const bruto = String(url ?? '').trim();
  if (!bruto) return ROTA_PADRAO_DO_PUSH;
  if (bruto.startsWith('#')) return normalizar(bruto.slice(1));

  // '/painel#/ajustes' ou 'https://host/painel#/ajustes': o hash manda (é a
  // mesma leitura que o app faz em `rotaAtual()`).
  const corte = bruto.indexOf('#');
  const hash = corte >= 0 ? bruto.slice(corte + 1) : '';
  if (hash && hash !== '/') return normalizar(hash);

  let caminho = corte >= 0 ? bruto.slice(0, corte) : bruto;
  try {
    caminho = new URL(caminho, 'https://app.invalido/').pathname; // URL completa
  } catch {
    /* não é URL: usa o próprio texto como caminho */
  }
  const limpo = caminho.replace(/^\/+/, '').replace(/\/+$/, '');
  return limpo ? normalizar(limpo) : '#/';
}

/** Garante o formato da rota interna: '#/caminho'. */
function normalizar(rota) {
  const texto = String(rota || '').trim();
  if (!texto || texto === '/') return '#/';
  return `#${texto.startsWith('/') ? texto : `/${texto}`}`;
}
