/**
 * ============================================================================
 *  registerSw.js — registro e ciclo de vida do Service Worker (PWA)
 *  O SW é servido de /service-worker.js (Cache-First para assets estáticos).
 * ============================================================================
 */

const listeners = { update: [], offline: [], online: [] };
let registration = null;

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
    if (tinhaControlador && !recarregando) {
      recarregando = true;
      window.location.reload();
    }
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
      if (waiting.state === 'activated') window.location.reload();
    });
    return true;
  }
  window.location.reload();
  return false;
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

export function swPronto() {
  return Boolean(navigator.serviceWorker?.controller);
}
