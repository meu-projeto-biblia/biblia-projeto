/**
 * ============================================================================
 *  pushRota.js — “para onde a notificação leva” (SEM DOM: dá para testar)
 *
 *  Regra: a notificação da portaria (“novo pedido de acesso”) leva ao **painel**
 *  — é lá que o dono aprova o aparelho.
 *
 *  ⚠️ O app usa CAMINHOS REAIS (`/`, `/painel`, `/livro/1/1`), sem “#” (pedido
 *  do dono: “deixe simples, apenas as reais”). O campo `url` do push pode chegar
 *  como caminho (`/painel`), URL completa, ou até vazio — a normalização fica
 *  aqui, pura e testada, e é a MESMA para os dois caminhos do clique (app aberto
 *  → o app navega; app fechado → o SW abre a janela).
 * ============================================================================
 */

/** Sem URL no payload, a notificação é da portaria → painel. */
export const ROTA_PADRAO_DO_PUSH = '/painel';

/**
 * Converte o `data.url` da notificação no caminho interno do app.
 * @param {string} url
 * @returns {string} caminho interno, ex.: '/painel'
 */
export function rotaDoPush(url) {
  const bruto = String(url ?? '').trim();
  if (!bruto) return ROTA_PADRAO_DO_PUSH;

  // Link antigo com “#” (o app já usou rotas por hash): o hash manda — assim
  // nada que já foi salvo no aparelho quebra.
  const corte = bruto.indexOf('#');
  if (corte >= 0) {
    const hash = bruto.slice(corte + 1).trim();
    if (hash && hash !== '/') return normalizar(hash);
    return corte === 0 ? ROTA_PADRAO_DO_PUSH : '/';
  }

  let caminho = bruto;
  try {
    caminho = new URL(caminho, 'https://app.invalido/').pathname; // URL completa
  } catch {
    /* não é URL: usa o próprio texto como caminho */
  }
  return normalizar(caminho);
}

/** Garante o formato do caminho interno: '/alguma-coisa' (ou '/'). */
function normalizar(rota) {
  const texto = String(rota || '').trim();
  if (!texto || texto === '/') return '/';
  return texto.startsWith('/') ? texto : `/${texto}`;
}

