/**
 * ============================================================================
 *  registerSw.js — registro e ciclo de vida do Service Worker (PWA)
 *  O SW é servido de /service-worker.js (Cache-First para assets estáticos).
 * ============================================================================
 */

const listeners = { update: [], offline: [], online: [] };
let registration = null;

/**
 * Trava de recarga automática por sessão.
 *
 * Uma atualização legítima precisa de UMA recarga. Se o navegador/CDN ficar
 * alternando o controlador do Service Worker (ou dois caminhos — SW e
 * `version.json` — pedirem recarga ao mesmo tempo), sem esta trava o app entra
 * em laço de “f5”. `sessionStorage` sobrevive ao reload e some quando a aba/app
 * é realmente fechado.
 */
const CHAVE_RECARGA_AUTOMATICA = 'biblia.recargaAutomatica';

export function recargaAutomaticaJaFeita() {
  try {
    return sessionStorage.getItem(CHAVE_RECARGA_AUTOMATICA) === '1';
  } catch {
    return false;
  }
}

export function marcarRecargaAutomatica() {
  try {
    sessionStorage.setItem(CHAVE_RECARGA_AUTOMATICA, '1');
  } catch {
    /* navegador sem sessionStorage: segue sem a trava */
  }
}

export function onSwEvent(tipo, handler) {
  if (listeners[tipo]) listeners[tipo].push(handler);
  return () => {
    listeners[tipo] = listeners[tipo].filter((h) => h !== handler);
  };
}

function emit(tipo, payload) {
  (listeners[tipo] || []).forEach((h) => {
    try {
      h(payload);
    } catch (err) {
      console.warn('[sw] listener falhou', err);
    }
  });
}

export async function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  const base = import.meta.env.BASE_URL || '/';
  const swUrl = `${base}service-worker.js`.replace('//', '/');

  try {
    registration = await navigator.serviceWorker.register(swUrl, {
      scope: base,
      updateViaCache: 'none',
    });
  } catch (err) {
    console.warn('[sw] registro falhou:', err?.message || err);
    return null;
  }
  // Ambientes que bloqueiam o SW (alguns navegadores/testes) podem resolver
  // `register()` sem devolver uma registration; não tente usar `null`.
  if (!registration) return null;

  registration.addEventListener('updatefound', () => {
    const novo = registration.installing;
    if (!novo) return;
    novo.addEventListener('statechange', () => {
      if (novo.state === 'installed' && navigator.serviceWorker.controller) {
        emit('update', { registration, worker: novo });
      }
    });
  });

  // Já existe um SW esperando? Avisa a UI.
  if (registration.waiting && navigator.serviceWorker.controller) {
    emit('update', { registration, worker: registration.waiting });
  }

  // Quando uma atualização assume o controle, recarrega UMA vez para o app
  // passar a rodar a build nova (o SW usa skipWaiting + clients.claim).
  const tinhaControlador = Boolean(navigator.serviceWorker.controller);
  let recarregando = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    document.documentElement.dataset.swControlled = 'true';
    if (!tinhaControlador || recarregando) return;
    // Já houve uma recarga automática nesta sessão: não transforma uma
    // eventual troca repetida de controlador em laço de reload.
    if (recargaAutomaticaJaFeita()) return;
    recarregando = true;
    marcarRecargaAutomatica();
    recarregar();
  });

  window.addEventListener('offline', () => emit('offline', true));
  window.addEventListener('online', () => emit('online', true));

  // Verificação periódica (a cada 30 min) e sempre que o app volta ao primeiro
  // plano (o Android costuma manter o PWA “vivo” em segundo plano).
  setInterval(() => registration?.update().catch(() => null), 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') registration?.update().catch(() => null);
  });

  return registration;
}

export function aplicarAtualizacao() {
  const waiting = registration?.waiting;
  if (waiting) {
    waiting.postMessage({ type: 'SKIP_WAITING' });
    waiting.addEventListener('statechange', () => {
      if (waiting.state === 'activated') recarregar();
    });
    return true;
  }
  recarregar();
  return false;
}

// ---------------------------------------------------------------------------
// Recarga educada: quem manda é o app (nunca no meio de uma leitura).
// O app chama `definirGuardaDeRecarga(() => !estaLendo())`; quando a guarda
// bloqueia, a recarga fica ADIADA e `aplicarRecargaAdiada()` a executa depois.
// ---------------------------------------------------------------------------
let podeRecarregarAgora = () => true;
let recargaAdiada = false;

/** O app define quando é hora segura de recarregar (ex.: fora da leitura). */
export function definirGuardaDeRecarga(fn) {
  podeRecarregarAgora = typeof fn === 'function' ? fn : () => true;
  if (recargaAdiada && podeRecarregarAgora()) aplicarRecargaAdiada();
}

/** Existe recarga esperando a hora certa? */
export function temRecargaAdiada() {
  return recargaAdiada;
}

/** Aplica a recarga que ficou esperando (chamado pelo app ao sair da leitura). */
export function aplicarRecargaAdiada() {
  if (!recargaAdiada) return false;
  recargaAdiada = false;
  window.location.reload();
  return true;
}

/** Recarrega agora — ou deixa adiado, se a guarda não permitir. */
function recarregar() {
  if (!podeRecarregarAgora()) {
    recargaAdiada = true;
    emit('update-pendente', true);
    return;
  }
  window.location.reload();
}

/** Força a checagem de atualização e recarrega (modo avançado dos Ajustes). */
export async function atualizarAgora() {
  try {
    await registration?.update();
  } catch {
    /* segue para o reload */
  }
  window.location.reload();
}

/** Envia mensagem ao SW ativo e (opcionalmente) espera a resposta. */
export function falarComSw(mensagem, { timeout = 5000 } = {}) {
  return new Promise((resolve) => {
    const sw = navigator.serviceWorker?.controller;
    if (!sw) {
      resolve(null);
      return;
    }
    const canal = new MessageChannel();
    const timer = setTimeout(() => resolve(null), timeout);
    canal.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    sw.postMessage(mensagem, [canal.port2]);
  });
}

/** Manda o SW precachear a lista de URLs (capítulos baixados). */
export function precachearUrls(urls) {
  const sw = navigator.serviceWorker?.controller;
  if (!sw || !Array.isArray(urls) || urls.length === 0) return Promise.resolve(null);
  // Resposta chega sem MessageChannel aqui (fire-and-forget com reply simples).
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 3000);
    const handler = (event) => {
      if (event.data?.type === 'PRECACHE_DONE') {
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('message', handler);
        resolve(event.data);
      }
    };
    navigator.serviceWorker.addEventListener('message', handler);
    sw.postMessage({ type: 'PRECACHE_URLS', urls });
  });
}

export function limparCachesDoSw() {
  return falarComSw({ type: 'CLEAR_ALL' });
}

/**
 * SAÍDA DE EMERGÊNCIA para quando o aparelho fica preso numa build antiga.
 *
 * Por quê existe: o PWA instalado (WebAPK) pode continuar rodando o bundle
 * velho guardado pelo Service Worker — e aí um bug já corrigido “continua
 * aparecendo” no celular. Limpar o cache e desregistrar o SW força o próximo
 * carregamento a vir da rede.
 *
 * ⚠️ Isto NÃO apaga os dados do aparelho: os livros baixados e as posições
 * ficam no IndexedDB (fora dos caches do SW).
 */
export async function forcarAtualizacaoTotal() {
  try {
    await limparCachesDoSw();
  } catch {
    /* sem SW ativo: segue para o reload */
  }
  try {
    const registros = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    await Promise.all(registros.map((registro) => registro.unregister().catch(() => null)));
  } catch {
    /* sem Service Worker: segue para o reload */
  }
  recarregar(); // respeita a guarda: nunca no meio da leitura
}

export function swPronto() {
  return Boolean(navigator.serviceWorker?.controller);
}
