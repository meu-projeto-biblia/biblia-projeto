/* ==========================================================================
 *  Projeto Bíblia — Service Worker (Cache-First para assets estáticos)
 *  Fonte: public/service-worker.js  →  build: dist/service-worker.js
 *  O vite-plugin-pwa injeta a lista de precache em `self.__WB_MANIFEST`.
 * ========================================================================== */

// ── O BUILD TROCA ESTE VALOR PELO SELO DA BUILD (vite.config.js) ─────────────
// É o que faz o navegador perceber que o Service Worker mudou e atualizar o app
// sozinho (sem “puxar para atualizar”). Não edite à mão.
const SW_VERSION = '1.0.4';
// Dados bíblicos: cache com versão própria (não precisa ser refeito a cada build).
const DATA_VERSION = 'data-1';
const STATIC_CACHE = `biblia-static-${SW_VERSION}`; // app shell precacheado
const RUNTIME_CACHE = `biblia-runtime-${SW_VERSION}`; // assets pedidos em runtime
const DATA_CACHE = `biblia-data-${DATA_VERSION}`; // capítulos em JSON (/data/**)
const PAGE_CACHE = `biblia-pages-${SW_VERSION}`; // navegações (index.html)
const OFFLINE_URL = '/offline.html';
const KEEP_CACHES = [STATIC_CACHE, RUNTIME_CACHE, DATA_CACHE, PAGE_CACHE];

const APP_SHELL = ['/', '/index.html', '/manifest.json', OFFLINE_URL, '/icons/icon.svg', '/icons/badge-96.png'];
const MAX_RUNTIME_ENTRIES = 500;

/** Assets estáticos servidos Cache-First. */
const STATIC_RE =
  /\.(?:js|mjs|css|woff2?|ttf|otf|eot|svg|png|jpe?g|webp|avif|gif|ico|json|txt|map|wasm)$/i;
/** Dados bíblicos versionados: também Cache-First (mudam só em nova build). */
const DATA_RE = /\/data\//;

/** Precache manifest injetado pelo vite-plugin-pwa (vazio em dev). */
const PRECACHE_URLS = (self.__WB_MANIFEST || [])
  .map((entry) => (typeof entry === 'string' ? entry : entry && entry.url))
  .filter(Boolean);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await Promise.allSettled(
        [...new Set([...APP_SHELL, ...PRECACHE_URLS])].map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => null),
        ),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('biblia-') && !KEEP_CACHES.includes(k))
          .map((k) => caches.delete(k)),
      );

      // Navigation preload: respostas de navegação mais rápidas.
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          /* navegador sem suporte */
        }
      }
      await self.clients.claim();
    })(),
  );
});

// --------------------------------------------------------------------------
// Estratégias de cache
// --------------------------------------------------------------------------

/**
 * Cache-First com revalidação em background (stale-while-revalidate):
 * responde imediatamente do cache e atualiza a cópia local em segundo plano.
 */
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) {
    fetch(request)
      .then((res) => {
        if (res && res.ok) return cache.put(request, res);
        return null;
      })
      .catch(() => null);
    return cached;
  }
  const response = await fetch(request);
  if (response && (response.ok || response.type === 'opaque')) {
    await cache.put(request, response.clone());
  }
  return response;
}

/** Rotas limpas do app (sem “#”) — entregues como shell (index.html). */
// Rotas REAIS do app (um segmento cada): o SW entrega o shell nelas — inclusive
// offline, porque o build gera um index.html para cada uma (copiar-rotas.mjs).
const ROTAS_LIMPA = new Set([
  '/painel', '/painel/',
  '/favoritos', '/favoritos/',
  '/ajustes', '/ajustes/',
  '/continuar', '/continuar/',
  '/leitura', '/leitura/',
  '/download', '/download/',
]);

/**
 * Navegação do app: SEMPRE busca o HTML na rede, **furando o cache do CDN**.
 *
 * `cache: 'reload'` (e não `'no-store'`) é de propósito: o `reload` manda
 * `Cache-Control: no-cache`/`Pragma: no-cache` na requisição, então o CDN
 * (Cloudflare/Render) **revalida** em vez de devolver o HTML que ele guardou.
 * Com `no-store` o navegador não usava o cache, mas o CDN servia o dele — o
 * aparelho continuava abrindo o bundle antigo mesmo depois do deploy (foi o
 * sintoma do “só atualiza puxando para recarregar”; itens 82/84 do README).
 *
 * O HTML é pequeno e é ele que aponta para os arquivos com hash da build atual.
 * Sem rede, cai no cache normalmente (o app continua abrindo offline).
 */
async function handleNavigation(request) {
  const cache = await caches.open(PAGE_CACHE);

  // Rota limpa (/painel): serve o shell — o arquivo do caminho pode nem existir.
  if (ROTAS_LIMPA.has(new URL(request.url).pathname)) {
    try {
      const shell = await fetch('/index.html', { cache: 'reload' });
      if (shell && shell.ok) {
        await cache.put('/index.html', shell.clone());
        return shell;
      }
    } catch {
      /* offline: cai no cache abaixo */
    }
    const guardado = (await cache.match('/index.html')) || (await caches.match('/index.html'));
    return guardado || (await caches.match(OFFLINE_URL)) || Response.error();
  }

  try {
    const preload = await request.preloadResponse;
    const response = preload || (await fetch(request, { cache: 'reload' }));
    if (response && response.ok) await cache.put('/index.html', response.clone());
    return response;
  } catch {
    const cached = (await cache.match('/index.html')) || (await caches.match('/index.html'));
    if (cached) return cached;
    return (await caches.match(OFFLINE_URL)) || Response.error();
  }
}

/** Mantém o cache de runtime dentro de um teto de entradas (limite de disco). */
async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(keys.slice(0, keys.length - maxEntries).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  // 1) Navegação (SPA)
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  // 2) APIs externas (Supabase, LLMs): nunca cachear, sempre rede.
  if (!sameOrigin) {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(JSON.stringify({ offline: true, error: 'sem-rede' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    return;
  }

  // 2.5) Selo da build: SEMPRE da rede (o app usa para se auto-atualizar).
  if (url.pathname === '/version.json') {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => Response.error()));
    return;
  }

  // 3) Assets estáticos e dados bíblicos → Cache-First
  if (STATIC_RE.test(url.pathname) || DATA_RE.test(url.pathname)) {
    const cacheName = DATA_RE.test(url.pathname) ? DATA_CACHE : RUNTIME_CACHE;
    event.respondWith(
      cacheFirst(request, cacheName).then((res) => {
        trimCache(cacheName, MAX_RUNTIME_ENTRIES);
        return res;
      }),
    );
    return;
  }

  // 4) Fallback geral: cache primeiro, rede depois, shell por último.
  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response && response.ok) {
          const cache = await caches.open(RUNTIME_CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return (await caches.match('/index.html')) || Response.error();
      }
    })(),
  );
});

// --------------------------------------------------------------------------
// Notificação padrão (Web Push): novo pedido de acesso na portaria
// --------------------------------------------------------------------------
self.addEventListener('push', (event) => {
  let dados = {};
  try {
    dados = event.data ? event.data.json() : {};
  } catch {
    dados = { body: (event.data && event.data.text && event.data.text()) || '' };
  }
  event.waitUntil(
    self.registration.showNotification(dados.title || 'Bíblia ARC — portaria', {
      body: dados.body || 'Alguém pedindo acesso ao app',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: 'biblia-portaria',
      renotify: true,
      data: { url: dados.url || '/painel' },
    }),
  );
});

/**
 * Clique na notificação → vai DIRETO ao painel (ou à rota que veio no payload).
 *
 * Três caminhos, nesta ordem:
 *   1) o app JÁ ESTÁ ABERTO → o SW avisa o app (`ABRIR_ROTA`) e o app navega
 *      sozinho, **sem recarregar** (mantém o estado; antes daqui só se dava
 *      `focus()` e a pessoa continuava onde estava — era a reclamação);
 *   2) o app não confirmou em ~500 ms (build antiga, sem o ouvinte) → o SW
 *      **navega** a janela aberta para o destino;
 *   3) nenhuma janela do app → abre uma nova já no destino.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const alvo = new URL(event.notification.data?.url || '/painel', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const clientes = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const aberto = clientes.find((cliente) => cliente.url.startsWith(self.location.origin));
      if (!aberto) return self.clients.openWindow(alvo);

      const confirmou = await pedirNavegacao(aberto, alvo);
      try {
        await aberto.focus();
      } catch {
        /* foco é best-effort */
      }
      if (!confirmou) {
        // 2) o app não respondeu: garante o destino navegando de verdade.
        try {
          await aberto.navigate(alvo);
        } catch {
          /* sem `navigate`: o app já está focado na tela de onde veio */
        }
      }
      return undefined;
    })(),
  );
});

/** Envia `ABRIR_ROTA` à janela e espera a confirmação do app (ou ~500 ms). */
function pedirNavegacao(cliente, alvo) {
  if (typeof MessageChannel === 'undefined' || typeof cliente.postMessage !== 'function') {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const canal = new MessageChannel();
    const temporizador = setTimeout(() => resolve(false), 500);
    canal.port1.onmessage = () => {
      clearTimeout(temporizador);
      resolve(true);
    };
    try {
      cliente.postMessage({ type: 'ABRIR_ROTA', url: alvo }, [canal.port2]);
    } catch {
      clearTimeout(temporizador);
      resolve(false);
    }
  });
}

// --------------------------------------------------------------------------
// Mensagens (atualização de SW, precache sob demanda, diagnóstico, limpeza)
// --------------------------------------------------------------------------
self.addEventListener('message', (event) => {
  const data = event.data || {};
  const reply = (payload) => {
    if (event.source && event.source.postMessage) event.source.postMessage(payload);
  };

  if (data.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting().then(() => reply({ type: 'SW_SKIPPED' })));
    return;
  }

  if (data.type === 'PRECACHE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(DATA_CACHE);
        let cached = 0;
        for (const url of data.urls) {
          try {
            const res = await fetch(url, { cache: 'reload' });
            if (res.ok) {
              await cache.put(url, res);
              cached += 1;
            }
          } catch {
            /* segue para o próximo item */
          }
        }
        reply({ type: 'PRECACHE_DONE', total: data.urls.length, cached });
      })(),
    );
    return;
  }

  if (data.type === 'CLEAR_ALL') {
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys.filter((k) => k.startsWith('biblia-')).map((k) => caches.delete(k)),
          ),
        )
        .then(() => reply({ type: 'CLEARED' })),
    );
    return;
  }

  if (data.type === 'SW_VERSION') reply({ type: 'SW_VERSION', version: SW_VERSION });
});
