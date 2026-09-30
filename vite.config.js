/**
 * ============================================================================
 *  Projeto Bíblia — configuração do Vite (+ PWA)
 *  Build de produção: dist/  (Render publica essa pasta)
 *  Service Worker: public/service-worker.js  →  dist/service-worker.js
 *  Estratégia: injectManifest (SW próprio, Cache-First) com o precache
 *  manifest gerado pelo vite-plugin-pwa em tempo de build.
 * ============================================================================
 */
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SW_DEST = path.resolve(ROOT, 'dist', 'service-worker.js');

/**
 * Guarda de integridade do Service Worker.
 *
 * O arquivo `public/service-worker.js` é a *fonte* do SW, mas o Vite também
 * copia tudo que está em `public/` para `dist/`. Sem cuidado, a cópia crua
 * (sem o precache manifest) sobrescreveria o SW gerado pelo plugin.
 * Este plugin guarda a versão pós-injeção e a restaura se a cópia vencer.
 */
function swIntegrityGuard() {
  let built = null;
  return {
    name: 'biblia:sw-integrity',
    apply: 'build',
    enforce: 'post',
    writeBundle: {
      order: 'post',
      async handler() {
        if (existsSync(SW_DEST)) built = await readFile(SW_DEST, 'utf8');
      },
    },
    closeBundle: {
      order: 'post',
      async handler() {
        if (!built || !existsSync(SW_DEST)) return;
        const atual = await readFile(SW_DEST, 'utf8');
        if (atual.includes('self.__WB_MANIFEST') && !built.includes('self.__WB_MANIFEST')) {
          await writeFile(SW_DEST, built, 'utf8');
          // eslint-disable-next-line no-console
          console.log('\n[biblia] service-worker.js restaurado (cópia crua do public/ foi descartada).');
        }
      },
    },
  };
}

/**
 * Selo da build: grava `dist/version.json` com um valor único por build.
 * O app compara esse selo com o do servidor (o SW o serve sempre da rede) e se
 * recarrega quando uma build nova é publicada — mesmo que o PWA esteja “vivo”
 * em memória ou servido por cache.
 */
function seloDaBuild() {
  return {
    name: 'biblia:selo-da-build',
    apply: 'build',
    enforce: 'post',
    closeBundle: {
      order: 'post',
      async handler() {
        const selo = Date.now();
        const destino = path.resolve(ROOT, 'dist', 'version.json');
        await writeFile(destino, JSON.stringify({ build: selo }), 'utf8').catch(() => null);

        // O Service Worker TAMBÉM leva o selo da build. Sem isso o arquivo do SW
        // nunca muda, o navegador não vê atualização e o app fica preso na versão
        // antiga em cache (só saía com “puxar para atualizar” no aparelho).
        // Carimbado, o navegador instala o SW novo, ele assume o controle e o app
        // se recarrega sozinho — como se espera de um PWA.
        const arquivoSw = path.resolve(ROOT, 'dist', 'service-worker.js');
        try {
          const codigo = await readFile(arquivoSw, 'utf8');
          // O plugin PWA transpila a fonte: no dist vira `var SW_VERSION = "1.0.4";`
          // (aspas duplas). A regex aceita var/const e aspas simples ou duplas.
          const carimbado = codigo.replace(
            /(var|const)\s+SW_VERSION\s*=\s*['"][^'"]*['"];/,
            (_tudo, tipo) => `${tipo} SW_VERSION = '${selo}';`,
          );
          if (carimbado === codigo) {
            // eslint-disable-next-line no-console
            console.warn('[biblia] aviso: SW_VERSION não encontrado para carimbar');
          } else {
            await writeFile(arquivoSw, carimbado, 'utf8');
          }
        } catch {
          /* sem SW no dist — segue sem carimbo */
        }

        // eslint-disable-next-line no-console
        console.log('\n[biblia] selo da build gravado em dist/version.json + service-worker.js');
      },
    },
  };
}

export default defineConfig({
  root: ROOT,
  publicDir: 'public',
  envDir: ROOT,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    cssCodeSplit: false,
    sourcemap: false,
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        // Vite 8 (Rolldown) espera manualChunks como função.
        manualChunks: (id) =>
          id.includes('@supabase/supabase-js') || id.includes('node_modules/@supabase')
            ? 'supabase'
            : undefined,
      },
    },
  },
  server: {
    host: true,
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: true,
    port: 4173,
  },
  plugins: [
    VitePWA({
      strategies: 'injectManifest',
      // Fonte do SW: public/service-worker.js (gerado em dist/service-worker.js)
      srcDir: 'public',
      filename: 'service-worker.js',
      outDir: 'dist',
      // O manifest é mantido à mão em public/manifest.json (Material 3)
      manifest: false,
      manifestFilename: 'manifest.json',
      injectRegister: false, // registro é feito em src/utils/registerSw.js
      registerType: 'autoUpdate',
      injectManifest: {
        globPatterns: [
          '**/*.{js,css,html,svg,png,ico,webmanifest,json,txt,woff,woff2}',
        ],
        globIgnores: [
          '**/data/livros/**', // baixados sob demanda pelo downloader (Etapa 3)
          '**/data/arc-*.json',
          '**/service-worker.js',
          '**/manifest.json',
          '**/version.json', // selo da build: sempre buscado na rede (auto-update)
        ],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        minify: false,
      },
      includeAssets: [
        'icons/icon.svg',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'manifest.json',
        'offline.html',
      ],
      devOptions: {
        enabled: true,
        type: 'module',
        navigateFallback: 'index.html',
      },
    }),
    swIntegrityGuard(),
    seloDaBuild(),
  ],
});
