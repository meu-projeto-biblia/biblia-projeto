/**
 * ============================================================================
 *  verificar-dados.mjs — auditoria dos JSONs de `public/data/livros/`
 *  (npm run verificar:dados [--limite=N])
 *
 *  Confere, livro por livro:
 *   • 66 arquivos na ordem canônica;
 *   • contagem de capítulos igual ao catálogo;
 *   • numeração de versículos contínua (1..N) em cada capítulo;
 *   • nenhum texto vazio, nenhum resto de HTML/selo;
 *   • total de versículos e de perícopes.
 * ============================================================================
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, '..');
const PASTA = join(RAIZ, 'public', 'data', 'livros');
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);
const limite = Number(args.limite || 0);

const catalogo = JSON.parse(readFileSync(join(RAIZ, 'data', 'livros.json'), 'utf8'));
const arquivos = readdirSync(PASTA).filter((f) => f.endsWith('.json') && f !== 'livros.json');

console.log('════════════════════════════════════════════════════════════');
console.log(' Auditoria dos dados locais (public/data/livros)');
console.log('════════════════════════════════════════════════════════════');
console.log(` Arquivos encontrados: ${arquivos.length}/66\n`);

let totalVersiculos = 0;
let totalPericopes = 0;
const problemas = [];
const fonteVista = new Set();

const alvos = limite ? catalogo.slice(0, limite) : catalogo;

for (const meta of alvos) {
  const caminho = join(PASTA, `${meta.slug}.json`);
  if (!existsSync(caminho)) {
    problemas.push(`${meta.nome}: arquivo ausente (${meta.slug}.json)`);
    continue;
  }

  const dados = JSON.parse(readFileSync(caminho, 'utf8').replace(/^\uFEFF/, ''));
  if (dados.fonte) fonteVista.add(dados.fonte);

  const capitulos = Object.keys(dados.capitulos || {});
  if (capitulos.length !== Number(meta.total_capitulos)) {
    problemas.push(`${meta.nome}: ${capitulos.length} capítulos (esperado ${meta.total_capitulos})`);
  }

  let versiculosLivro = 0;
  let pericopesLivro = 0;

  for (const cap of capitulos) {
    const lista = dados.capitulos[cap];
    const numeros = lista.map((v) => Number(v.numero));
    const esperado = Array.from({ length: lista.length }, (_, i) => i + 1);

    if (JSON.stringify(numeros) !== JSON.stringify(esperado)) {
      problemas.push(`${meta.nome} ${cap}: numeração fora de ordem (${numeros.slice(0, 6).join(',')}…)`);
    }
    for (const v of lista) {
      if (!v.texto || !String(v.texto).trim()) {
        problemas.push(`${meta.nome} ${cap}:${v.numero}: texto vazio`);
      }
      if (/<[a-z/][^>]*>/i.test(v.texto) || /\(\s*\d{1,3}\s*%\)\s*$/.test(v.texto)) {
        problemas.push(`${meta.nome} ${cap}:${v.numero}: sujeira no texto (HTML/selo)`);
      }
      if (v.titulo_subtitulo) pericopesLivro += 1;
    }
    versiculosLivro += lista.length;
  }

  totalVersiculos += versiculosLivro;
  totalPericopes += pericopesLivro;
  console.log(
    `  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(22)} caps ${String(capitulos.length).padStart(3)} · ` +
      `vers ${String(versiculosLivro).padStart(5)} · perícopes ${String(pericopesLivro).padStart(4)}`,
  );
}

console.log('\n────────────────────────────────────────────────────────────');
console.log(` Versículos : ${totalVersiculos.toLocaleString('pt-BR')}`);
console.log(` Perícopes  : ${totalPericopes.toLocaleString('pt-BR')}`);
fonteVista.forEach((f) => console.log(` Fonte      : ${f}`));
if (problemas.length) {
  console.log(`\n⚠️  ${problemas.length} problema(s):`);
  problemas.slice(0, 12).forEach((p) => console.log(`   • ${p}`));
  process.exit(1);
}
console.log('\n✔ Dados íntegros: numeração contínua, sem HTML e sem campos vazios.');
