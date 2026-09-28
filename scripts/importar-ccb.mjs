/**
 * ============================================================================
 *  importar-ccb.mjs — importa o texto da ARC (Bíblia da CCB) a partir do banco
 *  SQLite usado pelos apps da CCB (tabelas `books` e `verses`) para o formato
 *  offline-first do Projeto Bíblia: public/data/livros/<slug>.json
 *
 *  Uso:
 *    node scripts/importar-ccb.mjs --db=/caminho/biblia_arc.db \
 *         [--saida=public/data/livros] [--limite=5] [--sem-pericopes]
 *
 *  Requer Node ≥ 22.5 (módulo nativo `node:sqlite`).
 *
 *  O que este script faz com os dados da fonte:
 *   • mapa de abreviações da CCB → slug canônico (validado por `indice` e pela
 *     contagem de capítulos do catálogo data/livros.json);
 *   • remove marcação HTML (<i>, <span class="woj">, small-caps…), convertendo
 *     as versões em small-caps para MAIÚSCULAS (“SENHOR”);
 *   • usa `header` (+ `subheader`) como perícope → coluna titulo_subtitulo;
 *   • remove duplicatas de posição (algumas edições imprimem o mesmo número
 *     duas vezes), mantendo o texto mais completo;
 *   • preserva perícopes já existentes no arquivo de destino quando a fonte não
 *     trouxer cabeçalho para aquele versículo.
 * ============================================================================
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, '..');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);

const caminhoDb = resolve(RAIZ, String(args.db || ''));
const saida = resolve(RAIZ, String(args.saida || join('public', 'data', 'livros')));
const limite = Number(args.limite || 0);
const usarPericopes = !args['sem-pericopes'];
const FONTE = String(
  args.fonte || 'João Ferreira de Almeida — Revista e Corrigida (ARC), edição usada na CCB',
);

if (!caminhoDb || !existsSync(caminhoDb)) {
  console.error(`✖ Informe o banco: --db=/caminho/biblia_arc.db`);
  process.exit(1);
}

/** Abreviações usadas pela base da CCB, na ordem canônica (1..66). */
const ABREV_CCB = [
  'gen', 'exod', 'lev', 'num', 'deut', 'josh', 'judg', 'ruth', '1sam', '2sam',
  '1kgs', '2kgs', '1chr', '2chr', 'ezra', 'neh', 'esth', 'job', 'ps', 'prov',
  'eccl', 'song', 'isa', 'jer', 'lam', 'ezek', 'dan', 'hos', 'joel', 'amos',
  'obad', 'jonah', 'mic', 'nah', 'hab', 'zeph', 'hag', 'zech', 'mal', 'matt',
  'mark', 'luke', 'john', 'acts', 'rom', '1cor', '2cor', 'gal', 'eph', 'phil',
  'col', '1thess', '2thess', '1tim', '2tim', 'titus', 'phlm', 'heb', 'jas',
  '1pet', '2pet', '1john', '2john', '3john', 'jude', 'rev',
];

const CATALOGO = JSON.parse(readFileSync(join(RAIZ, 'data', 'livros.json'), 'utf8'));
if (ABREV_CCB.length !== CATALOGO.length) {
  console.error('✖ A lista de abreviações não casa com o catálogo (66 livros).');
  process.exit(1);
}
const MAPA = new Map(ABREV_CCB.map((abrev, i) => [abrev, CATALOGO[i]]));

// -------------------------------------------------------------- limpeza de texto
const ENTIDADES = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

/** Converte o HTML da fonte em texto limpo (small-caps → MAIÚSCULAS). */
export function limparTexto(bruto) {
  let t = String(bruto ?? '');
  // small-caps (usado para o nome divino) → MAIÚSCULAS
  t = t.replace(/<span[^>]*small-caps[^>]*>(.*?)<\/span>/gis, (_, conteudo) => conteudo.toUpperCase());
  // demais tags fora
  t = t.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '');
  Object.entries(ENTIDADES).forEach(([ent, ch]) => {
    t = t.split(ent).join(ch);
  });
  return t.replace(/\s+/g, ' ').trim();
}

/** Cabeçalho de perícope: header (+ subheader). */
export function montarPericope(header, subheader) {
  const h = limparTexto(header);
  const s = limparTexto(subheader);
  if (h && s) return `${h} — ${s}`;
  return h || s || null;
}

// ------------------------------------------------------------------- execução
console.log('════════════════════════════════════════════════════════════');
console.log(' Importar ARC (base da CCB) → formato do Projeto Bíblia');
console.log('════════════════════════════════════════════════════════════');
console.log(` Banco   : ${caminhoDb}`);
console.log(` Saída   : ${saida}`);
console.log(` Fonte   : ${FONTE}`);

mkdirSync(saida, { recursive: true });

const db = new DatabaseSync(caminhoDb);
const tabelas = db
  .prepare("select name from sqlite_master where type = 'table'")
  .all()
  .map((t) => t.name);
if (!tabelas.includes('books') || !tabelas.includes('verses')) {
  console.error(`✖ Tabelas esperadas (books, verses) não encontradas. Encontrado: ${tabelas.join(', ')}`);
  process.exit(1);
}

const totalFonte = db.prepare('select count(*) as c from verses').get().c;
console.log(` Linhas na fonte: ${totalFonte}\n`);

const lerVersiculos = db.prepare(
  'select chapter, verse, header, subheader, text from verses where book = ? order by chapter, verse',
);

const alertas = [];
let totalVersiculos = 0;
let totalBytes = 0;
let totalPericopes = 0;
let totalDuplicatas = 0;
const t0 = Date.now();

CATALOGO.forEach((meta, indice) => {
  if (limite && indice >= limite) return;
  const abrev = ABREV_CCB[indice];
  const linhas = lerVersiculos.all(abrev);

  if (!linhas.length) {
    alertas.push(`${meta.nome}: nenhuma linha na base (abreviação ${abrev})`);
    return;
  }

  // -------- agrupa por capítulo, deduplicando posições repetidas ------------
  const porCapitulo = new Map();
  linhas.forEach((r) => {
    const cap = Number(r.chapter);
    const numero = Number(r.verse);
    if (!porCapitulo.has(cap)) porCapitulo.set(cap, new Map());
    const capitulo = porCapitulo.get(cap);
    const texto = limparTexto(r.text);
    const pericope = usarPericopes ? montarPericope(r.header, r.subheader) : null;

    if (capitulo.has(numero)) totalDuplicatas += 1;
    const anterior = capitulo.get(numero);
    // Mantém o texto mais completo; se empatar, o que tiver perícope.
    const melhor =
      !anterior ||
      texto.length > anterior.texto.length ||
      (texto.length === anterior.texto.length && !anterior.titulo_subtitulo && pericope)
        ? { numero, texto, titulo_subtitulo: pericope }
        : anterior;
    capitulo.set(numero, melhor);
  });

  if (porCapitulo.size !== Number(meta.total_capitulos)) {
    alertas.push(`${meta.nome}: ${porCapitulo.size} capítulos na base × ${meta.total_capitulos} no catálogo`);
  }

  // -------- preserva perícopes antigas quando a fonte não trouxer -----------
  const destino = join(saida, `${meta.slug}.json`);
  const pericopesAntigas = {};
  if (existsSync(destino)) {
    try {
      const anterior = JSON.parse(readFileSync(destino, 'utf8').replace(/^\uFEFF/, ''));
      Object.entries(anterior.capitulos || {}).forEach(([cap, versiculos]) => {
        versiculos.forEach((v) => {
          if (v?.titulo_subtitulo) pericopesAntigas[`${cap}:${v.numero}`] = v.titulo_subtitulo;
        });
      });
    } catch {
      /* destino ilegível: ignora */
    }
  }

  const capitulosSaida = {};
  let versiculosLivro = 0;
  let pericopesLivro = 0;

  [...porCapitulo.entries()]
    .sort((a, b) => a[0] - b[0])
    .forEach(([cap, versiculos]) => {
      const lista = [...versiculos.values()]
        .sort((a, b) => a.numero - b.numero)
        .map((v) => {
          const titulo = v.titulo_subtitulo || pericopesAntigas[`${cap}:${v.numero}`] || null;
          if (titulo) pericopesLivro += 1;
          return { numero: v.numero, texto: v.texto, titulo_subtitulo: titulo, paragrafo: false };
        })
        .filter((v) => v.texto);
      capitulosSaida[String(cap)] = lista;
      versiculosLivro += lista.length;
    });

  writeFileSync(
    destino,
    `${JSON.stringify({
      livro_id: meta.id,
      slug: meta.slug,
      nome: meta.nome,
      fonte: FONTE,
      perifericos: { versiculos: versiculosLivro, capitulos: porCapitulo.size, pericopes: pericopesLivro },
      capitulos: capitulosSaida,
    })}\n`,
    'utf8',
  );

  totalVersiculos += versiculosLivro;
  totalPericopes += pericopesLivro;
  totalBytes += statSync(destino).size;
  console.log(
    `  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(22)} caps ${String(porCapitulo.size).padStart(3)}  ` +
      `vers ${String(versiculosLivro).padStart(5)}  perícopes ${String(pericopesLivro).padStart(4)}  ` +
      `${(statSync(destino).size / 1024).toFixed(0).padStart(4)} KB`,
  );
});

console.log('\n────────────────────────────────────────────────────────────');
console.log(` Versículos gravados  : ${totalVersiculos.toLocaleString('pt-BR')}`);
console.log(` Perícopes (header)   : ${totalPericopes.toLocaleString('pt-BR')}`);
console.log(` Duplicatas removidas : ${totalDuplicatas}`);
console.log(` Tamanho total        : ${(totalBytes / 1048576).toFixed(2)} MB`);
console.log(` Tempo                : ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (alertas.length) {
  console.log(`\n⚠️  ${alertas.length} alerta(s):`);
  alertas.slice(0, 10).forEach((a) => console.log(`   • ${a}`));
} else {
  console.log(' ✔ Capítulos conferem com o catálogo nos 66 livros.');
}
console.log('\nPróximos passos:');
console.log('  npm run db:seed:completo     # envia tudo para o Supabase em lotes');
console.log('  npm run build                # empacota em dist/ (offline)');
