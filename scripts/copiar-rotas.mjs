/**
 * ============================================================================
 *  copiar-rotas.mjs — rotas limpas no build (npm run build)
 *
 *  Copia dist/index.html → dist/painel/index.html para o link curto
 *  https://…/painel abrir o painel SEM “#” (o app detecta o caminho em
 *  `rotaAtual()` e o Service Worker entrega o shell nessa rota).
 *
 *  Roda DEPOIS do vite build (ver o script "build" no package.json).
 * ============================================================================
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(RAIZ, 'dist');
const ROTAS = ['painel'];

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
