/**
 * ============================================================================
 *  importar-biblia.mjs — converte uma Bíblia completa (JSON) para o formato
 *  do app: public/data/livros/<slug>.json   (offline-first, 66 arquivos)
 *
 *  Uso:
 *    node scripts/importar-biblia.mjs --entrada=/tmp/acf.json \
 *         [--saida=public/data/livros] [--limite=5] [--fonte="ACF"]
 *
 *  Formatos aceitos na entrada:
 *    A) [ { "name": "Gênesis", "abbrev": "gn", "chapters": [ ["v1","v2"], ... ] } ]
 *    B) [ { "nome": "Gênesis", "abrev": "gn", "capitulos": { "1": [...] } } ]
 *
 *  ⚠️  O mapeamento livro→slug é feito POR POSIÇÃO (ordem canônica 1..66) com
 *  validação das contagens de capítulos contra data/livros.json. Isso evita
 *  colisões de abreviação (ex.: “Jó” e “João” normalizam para “jo”).
 *
 *  Perícopes (titulo_subtitulo): a fonte completa não traz os subtítulos da ARC,
 *  então este script PRESERVA os que já existirem no arquivo de destino
 *  (caso de Gênesis/João, semeados com subtítulos na amostra).
 * ============================================================================
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, '..');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);

const entrada = resolve(RAIZ, String(args.entrada || ''));
const saida = resolve(RAIZ, String(args.saida || join('public', 'data', 'livros')));
const limite = Number(args.limite || 0);
const FONTE = String(args.fonte || 'fonte externa');

if (!entrada || !existsSync(entrada)) {
  console.error(`✖ Informe uma entrada válida: --entrada=/caminho/biblia.json`);
  process.exit(1);
}

// ---------------------------------------------------------------- utilitários
const CATALOGO = JSON.parse(readFileSync(join(RAIZ, 'data', 'livros.json'), 'utf8'));

/** Lê JSON tolerando BOM (utf-8-sig). */
function lerJson(caminho) {
  const bruto = readFileSync(caminho, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(bruto);
}

/** Extrai, de um capítulo qualquer, a lista de textos (strings) ou objetos. */
function listarVersiculos(capitulo) {
  if (Array.isArray(capitulo)) return capitulo;
  if (capitulo && typeof capitulo === 'object') {
    return Object.keys(capitulo)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => capitulo[k])
      .flat();
  }
  return [];
}

/** Normaliza a entrada para [{ nome, abbrev, capitulos: [[str, ...], ...] }]. */
function normalizarEntrada(dados) {
  // Formato "flat": { metadata, verses: [{ book, chapter, verse, text }] }
  // (padrão JFA-RC / Almeida Revista e Corrigida) — agrupa por livro/capítulo.
  if (dados && Array.isArray(dados.verses)) {
    const porLivro = new Map();
    dados.verses.forEach((v) => {
      const id = Number(v.book);
      if (!porLivro.has(id)) porLivro.set(id, { nome: v.book_name || '', abbrev: '', capitulos: new Map() });
      const livro = porLivro.get(id);
      const cap = Number(v.chapter);
      if (!livro.capitulos.has(cap)) livro.capitulos.set(cap, []);
      // O marcador ¶ indica início de parágrafo na ARC.
      const bruto = String(v.text || '');
      const paragrafo = /^\s*¶/.test(bruto);
      livro.capitulos.get(cap).push({
        numero: Number(v.verse),
        texto: bruto.replace(/^\s*¶\s*/, ''),
        paragrafo,
      });
    });

    return [...porLivro.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, livro]) => ({
        nome: livro.nome,
        abbrev: livro.abbrev,
        capitulos: [...livro.capitulos.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, versiculos]) => versiculos.sort((a, b) => a.numero - b.numero)),
      }));
  }

  const lista = Array.isArray(dados) ? dados : dados.livros || [];
  return lista.map((livro) => {
    const bruto = livro.chapters ?? livro.capitulos ?? livro.versiculos ?? [];
    let capitulos;
    if (Array.isArray(bruto)) {
      capitulos = bruto.map((cap) => listarVersiculos(cap));
    } else {
      capitulos = Object.keys(bruto)
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => listarVersiculos(bruto[k]));
    }
    return {
      nome: livro.name ?? livro.nome ?? '',
      abbrev: livro.abbrev ?? livro.abrev ?? livro.sigla ?? '',
      capitulos,
    };
  });
}

// -------------------------------------------------------------------- execução
console.log('════════════════════════════════════════════════════════════');
console.log(' Importar Bíblia completa → formato do Projeto Bíblia');
console.log('════════════════════════════════════════════════════════════');
console.log(` Entrada : ${entrada}`);
console.log(` Saída   : ${saida}`);
console.log(` Fonte   : ${FONTE}`);

const dados = lerJson(entrada);
const livros = normalizarEntrada(dados);
console.log(` Livros encontrados: ${livros.length}\n`);

if (livros.length !== CATALOGO.length) {
  console.error(
    `✖ Esperado ${CATALOGO.length} livros em ordem canônica, recebido ${livros.length}. ` +
      'Ajuste a entrada antes de continuar (o mapeamento é por posição).',
  );
  process.exit(1);
}

mkdirSync(saida, { recursive: true });

const alertas = [];
let totalVersiculos = 0;
let totalBytes = 0;
const antesDe = Date.now();

CATALOGO.forEach((meta, indice) => {
  if (limite && indice >= limite) return;

  const fonte = livros[indice];
  const capitulos = fonte.capitulos;

  // ---- validação de integridade estrutural (contagem de capítulos) --------
  if (capitulos.length !== Number(meta.total_capitulos)) {
    alertas.push(
      `${meta.nome}: ${capitulos.length} capítulos na fonte × ${meta.total_capitulos} no catálogo`,
    );
  }

  // ---- perícopes existentes no destino (para não perder os da amostra) ----
  const destino = join(saida, `${meta.slug}.json`);
  let pericopesAntigas = {};
  if (existsSync(destino)) {
    try {
      const anterior = lerJson(destino);
      Object.entries(anterior.capitulos || {}).forEach(([cap, versiculos]) => {
        versiculos.forEach((v) => {
          if (v?.titulo_subtitulo) {
            pericopesAntigas[`${cap}:${v.numero}`] = {
              titulo_subtitulo: v.titulo_subtitulo,
              paragrafo: Boolean(v.paragrafo),
            };
          }
        });
      });
    } catch {
      /* destino ilegível: segue sem perícopes antigas */
    }
  }

  // ---- monta o JSON no formato do app ------------------------------------
  const capitulosSaida = {};
  let versiculosLivro = 0;

  capitulos.forEach((versiculos, i) => {
    const cap = String(i + 1);
    const lista = versiculos
      .map((item, j) => {
        const numero = Number(item?.numero ?? j + 1);
        const texto = String(item?.texto ?? item ?? '').replace(/\s+/g, ' ').trim();
        if (!texto) return null;
        const antiga = pericopesAntigas[`${cap}:${numero}`];
        return {
          numero,
          texto,
          // Perícope: preserva o título ARC do arquivo anterior (a fonte completa
          // não traz subtítulos); o flag de parágrafo vem da própria fonte (¶).
          titulo_subtitulo: antiga?.titulo_subtitulo ?? item?.titulo_subtitulo ?? null,
          paragrafo: Boolean(item?.paragrafo),
        };
      })
      .filter(Boolean);

    capitulosSaida[cap] = lista;
    versiculosLivro += lista.length;
  });

  const conteudo = JSON.stringify({
    livro_id: meta.id,
    slug: meta.slug,
    nome: meta.nome,
    fonte: FONTE,
    capitulos: capitulosSaida,
  });

  writeFileSync(destino, `${conteudo}\n`, 'utf8');
  totalVersiculos += versiculosLivro;
  totalBytes += statSync(destino).size;

  const kb = (statSync(destino).size / 1024).toFixed(0);
  console.log(
    `  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(22)} caps ${String(
      capitulos.length,
    ).padStart(3)}  versículos ${String(versiculosLivro).padStart(5)}  ${kb.padStart(5)} KB`,
  );
});

console.log('\n────────────────────────────────────────────────────────────');
console.log(` Versículos gravados : ${totalVersiculos.toLocaleString('pt-BR')}`);
console.log(` Tamanho total       : ${(totalBytes / 1048576).toFixed(2)} MB`);
console.log(` Tempo               : ${((Date.now() - antesDe) / 1000).toFixed(1)} s`);
if (alertas.length) {
  console.log(`\n⚠️  ${alertas.length} alerta(s) de contagem de capítulos:`);
  alertas.slice(0, 12).forEach((a) => console.log(`   • ${a}`));
} else {
  console.log(' ✔ Contagem de capítulos confere com o catálogo nos 66 livros.');
}
console.log('\nPróximos passos:');
console.log('  npm run build                      # empacota os dados em dist/');
console.log('  npm run db:seed:completo           # sobe tudo para o Supabase em lotes');
