/**
 * ============================================================================
 *  check-sintaxe.mjs — valida a sintaxe de todo o código (npm run check)
 *  Usa `node --check` em cada .js/.mjs do projeto (src, scripts, public, raiz).
 * ============================================================================
 */
import { readdirSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const executar = promisify(execFile);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IGNORAR = new Set(['node_modules', 'dist', '.git', '.vite']);
const EXTENSOES = new Set(['.js', '.mjs']);

function listar(diretorio, acumulado = []) {
  for (const entrada of readdirSync(diretorio)) {
    if (IGNORAR.has(entrada)) continue;
    const completo = path.join(diretorio, entrada);
    const info = statSync(completo);
    if (info.isDirectory()) listar(completo, acumulado);
    else if (EXTENSOES.has(path.extname(entrada))) acumulado.push(completo);
  }
  return acumulado;
}

const arquivos = listar(RAIZ).sort();
let falhas = 0;

for (const arquivo of arquivos) {
  const relativo = path.relative(RAIZ, arquivo);
  try {
    // eslint-disable-next-line no-await-in-loop
    await executar(process.execPath, ['--check', arquivo]);
    console.log(`  ok   ${relativo}`);
  } catch (erro) {
    falhas += 1;
    console.error(`  ERRO ${relativo}`);
    console.error(String(erro.stderr || erro.message).trim().split('\n').slice(0, 6).join('\n'));
  }
}

console.log(`\n${arquivos.length} arquivos verificados · ${falhas} com erro`);
process.exit(falhas ? 1 : 0);
