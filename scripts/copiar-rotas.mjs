/**
 * ============================================================================
 *  copiar-rotas.mjs — rotas REAIS no build (npm run build)
 *
 *  O Render (static site) NÃO tem o “SPA fallback” ativo: qualquer caminho
 *  desconhecido devolve 404. Como o app agora usa CAMINHOS REAIS (`/painel`,
 *  `/favoritos`, `/leitura?l=1&c=1`…), cada rota de UM segmento ganha um
 *  `index.html` próprio aqui no build — assim abrir/reloadar/deep-link funciona
 *  em qualquer hospedagem estática, sem depender de configuração do servidor ✓.
 *
 *  Regras que mantêm isto simples:
 *    • só rotas de **um segmento** entram aqui (`/leitura`, não `/livro/1/1`);
 *    • a leitura leva o capítulo na **query** (`/leitura?l=<id>&c=<cap>`);
 *    • o Service Worker entrega o mesmo shell para essas rotas (offline também).
 *
 *  Roda DEPOIS do vite build (ver o script "build" no package.json).
 * ============================================================================
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(RAIZ, 'dist');
const ROTAS = ['painel', 'favoritos', 'ajustes', 'continuar', 'leitura', 'download'];

const origem = path.join(DIST, 'index.html');
if (!existsSync(origem)) {
  console.error('copiar-rotas: dist/index.html não existe — rode o `vite build` antes.');
  process.exit(1);
}

ROTAS.forEach((rota) => {
  const destino = path.join(DIST, rota);
  mkdirSync(destino, { recursive: true });
  copyFileSync(origem, path.join(destino, 'index.html'));
  console.log(`  ok   dist/${rota}/index.html`);
});

