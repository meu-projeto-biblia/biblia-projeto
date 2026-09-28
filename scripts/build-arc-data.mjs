#!/usr/bin/env node
/**
 * ============================================================================
 *  scripts/build-arc-data.mjs — converte um JSON grande da ARC nos arquivos
 *  estáticos consumidos pelo app: public/data/livros/<slug>.json
 *
 *  Formatos de entrada aceitos
 *    1) Amostra normalizada (o que este projeto gera):
 *         { "livros": [ { "livro_id": 1, "slug": "genesis",
 *                         "capitulos": { "1": [ { numero, texto, ... } ] } } ] }
 *    2) Array de livros (formato comum de dumps da ARC):
 *         [ { "nome": "Gênesis", "abbrev": "gn", "chapters": [ [ "v1", "v2" ], ... ] } ]
 *       ("chapters" também pode ser [ { "1": [...] }, ... ] ou { "1": [...] })
 *    3) Objeto indexado pelo nome do livro:
 *         { "Gênesis": { "1": [ "texto do v1", ... ] } }
 *
 *  O slug vem de data/livros.json (nome/abreviação → slug), então nomes fora
 *  dos 66 livros são avisados e ignorados.
 *
 *  Uso:
 *    node scripts/build-arc-data.mjs --entrada=ARQ.json [--saida=public/data/livros] [--limite=N]
 * ============================================================================
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, '..');

/** Livros processados por rodada (grava em lotes e devolve o event loop). */
const LOTE_LIVROS = 8;
/** Cede o controle para o event loop entre lotes (evita travar no celular). */
const ceder = () => new Promise((r) => setImmediate(r));

// ---------------------------------------------------------------------------
// 1) Linha de comando
// ---------------------------------------------------------------------------
function lerArgumentos(argv) {
  const opts = {
    entrada: '',
    saida: join(RAIZ, 'public', 'data', 'livros'),
    catalogo: join(RAIZ, 'data', 'livros.json'),
    limite: 0, // 0 = sem limite
    verboso: false,
    ajuda: false,
  };
  for (const arg of argv) {
    if (arg.startsWith('--entrada=')) opts.entrada = arg.slice('--entrada='.length).replace(/^["']|["']$/g, '');
    else if (arg.startsWith('--saida=')) opts.saida = arg.slice('--saida='.length).replace(/^["']|["']$/g, '');
    else if (arg.startsWith('--catalogo=')) opts.catalogo = arg.slice('--catalogo='.length);
    else if (arg.startsWith('--limite=')) {
      const n = Number(arg.slice('--limite='.length));
      if (Number.isInteger(n) && n > 0) opts.limite = n;
    } else if (arg === '--verbose' || arg === '-v') opts.verboso = true;
    else if (arg === '--ajuda' || arg === '-h' || arg === '--help') opts.ajuda = true;
    else if (arg.trim() && !arg.startsWith('-')) opts.entrada = arg.trim(); // posicional
    else if (arg.trim()) console.warn(`[aviso] argumento ignorado: ${arg}`);
  }
  return opts;
}

const textoAjuda = `
scripts/build-arc-data.mjs — JSON grande da ARC → public/data/livros/<slug>.json

  node scripts/build-arc-data.mjs --entrada=ARQ.json [--saida=DIR] [--limite=N]

Opções
  --entrada=CAMINHO  JSON de origem (obrigatório)
  --saida=DIR        pasta de destino (padrão: public/data/livros)
  --catalogo=CAMINHO catálogo nome/abreviação → slug (padrão: data/livros.json)
  --limite=N         processa no máximo N livros (útil para testar)
  --verbose          mostra cada capítulo gravado
  -h, --help         esta ajuda

Formatos aceitos
  1) { "livros": [ { "livro_id", "slug", "capitulos": { "1": [ ... ] } } ] }
  2) [ { "nome", "abbrev", "chapters": [ [ "versículo 1", ... ] ] } ]
  3) { "Gênesis": { "1": [ "versículo 1", ... ] } }
`;
// ---------------------------------------------------------------------------
// 2) Catálogo dos 66 livros → índice de nomes/abreviações para slug/id
// ---------------------------------------------------------------------------
/** Normaliza para comparação: sem acento, minúsculo, sem espaços e pontos. */
function normalizar(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s.·_-]/g, '')
    .trim();
}

function carregarCatalogo(caminho) {
  const livros = JSON.parse(readFileSync(caminho, 'utf8'));
  if (!Array.isArray(livros) || !livros.length) {
    throw new Error(`catálogo inválido (esperado array): ${caminho}`);
  }
  const porChave = new Map();
  const porSlug = new Map();
  for (const l of livros) {
    porSlug.set(l.slug, l);
    for (const chave of [l.slug, l.nome, l.abreviacao ?? l.abrev]) {
      // A chave exata vence: resolve "Jo" (João) contra "Jó" (Jó).
      if (chave && !porChave.has(String(chave))) porChave.set(String(chave), l);
    }
  }
  return { livros, porChave, porSlug };
}

/** Descobre o livro a partir de {nome}, {abbrev} ou até do slug cru. */
function acharLivro(catalogo, ...pistas) {
  for (const pista of pistas) {
    if (!pista) continue;
    const bruto = String(pista).trim();
    if (!bruto) continue;
    if (catalogo.porChave.has(bruto)) return catalogo.porChave.get(bruto);
    if (catalogo.porSlug.has(bruto)) return catalogo.porSlug.get(bruto);
    const semPonto = bruto.replace(/\.$/, '');
    if (catalogo.porChave.has(semPonto)) return catalogo.porChave.get(semPonto);
    // Último recurso: comparar sem acento/caixa/espaço contra as três chaves.
    const alvo = normalizar(bruto);
    for (const [chave, livro] of catalogo.porChave) {
      if (normalizar(chave) === alvo) return livro;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3) Normalização de versículos e capítulos
// ---------------------------------------------------------------------------
/** Aceita "texto" puro ou objeto {numero|verse, texto|text, titulo_subtitulo, paragrafo}. */
function normalizarVersiculo(item, indice) {
  const numeroPadrao = indice + 1;
  if (item == null) return null;
  if (typeof item === 'string' || typeof item === 'number') {
    const texto = String(item).trim();
    return texto ? { numero: numeroPadrao, texto, titulo_subtitulo: null, paragrafo: false } : null;
  }
  if (typeof item !== 'object') return null;
  const texto = String(item.texto ?? item.text ?? item.t ?? '').trim();
  if (!texto) return null;
  const numero = Number(item.numero ?? item.verse ?? item.v ?? numeroPadrao);
  const tituloBruto = item.titulo_subtitulo ?? item.titulo ?? item.title ?? item.heading ?? null;
  const titulo = tituloBruto == null ? null : String(tituloBruto).trim() || null;
  return {
    numero: Number.isInteger(numero) && numero > 0 ? numero : numeroPadrao,
    texto,
    titulo_subtitulo: titulo,
    paragrafo: Boolean(item.paragrafo ?? item.paragraph ?? false),
  };
}

/** Transforma uma lista de versículos (qualquer formato) em array limpo. */
function normalizarLista(lista) {
  if (!Array.isArray(lista)) return [];
  const versiculos = [];
  lista.forEach((item, i) => {
    const v = normalizarVersiculo(item, i);
    if (v) versiculos.push(v);
  });
  // Reordena por número (dumps fora de ordem) e remove duplicados.
  versiculos.sort((a, b) => a.numero - b.numero);
  const vistos = new Set();
  return versiculos.filter((v) => (vistos.has(v.numero) ? false : (vistos.add(v.numero), true)));
}

/**
 * Converte o campo de capítulos em { "1": [versículos], "2": [...] }.
 * @param {any} capitulos array de arrays, array de objetos ou objeto indexado
 */
function normalizarCapitulos(capitulos) {
  const saida = {};
  if (!capitulos) return saida;

  if (Array.isArray(capitulos)) {
    capitulos.forEach((cap, i) => {
      // Duas formas comuns: [[v1, v2], ...] ou [{ "1": [...] }, ...]
      let lista = cap;
      if (cap && !Array.isArray(cap) && typeof cap === 'object') {
        const chaves = Object.keys(cap);
        lista = chaves.length === 1 ? cap[chaves[0]] : chaves.map((k) => cap[k]);
      }
      const versiculos = normalizarLista(lista);
      if (versiculos.length) saida[String(i + 1)] = versiculos;
    });
    return saida;
  }

  if (typeof capitulos === 'object') {
    for (const [numero, lista] of Object.entries(capitulos)) {
      const n = Number(numero);
      if (!Number.isInteger(n) || n < 1) continue;
      const versiculos = normalizarLista(lista);
      if (versiculos.length) saida[String(n)] = versiculos;
    }
    return saida;
  }

  return saida;
}
// ---------------------------------------------------------------------------
// 4) Extração dos livros a partir dos formatos aceitos
// ---------------------------------------------------------------------------
/**
 * Devolve "candidatos": {pistas, livroId, capitulos, origem}.
 * @param {any} dados conteúdo já parseado do JSON de entrada
 */
function extrairLivros(dados) {
  const candidatos = [];

  const comoAmostra = (lista) => {
    for (const l of lista) {
      if (!l || typeof l !== 'object') continue;
      candidatos.push({
        pistas: [l.slug, l.nome, l.abbrev, l.abbr, l.sigla, l.livro],
        livroId: Number(l.livro_id ?? l.livroId ?? 0) || null,
        capitulos: normalizarCapitulos(l.capitulos ?? l.chapters ?? l.versiculos),
        origem: l.slug || l.nome || `livro_id ${l.livro_id}`,
      });
    }
  };

  if (Array.isArray(dados)) {
    comoAmostra(dados);
  } else if (dados && typeof dados === 'object') {
    if (Array.isArray(dados.livros)) {
      comoAmostra(dados.livros); // amostra normalizada deste projeto
    } else {
      // Objeto indexado: { "Gênesis": { "1": [...] } } | { "Gênesis": [[...]] }
      const ignorar = ['referencias', 'textus', 'textus_receptus', 'descricao', 'meta', 'versao'];
      for (const [chave, valor] of Object.entries(dados)) {
        if (ignorar.includes(chave)) continue;
        candidatos.push({
          pistas: [chave],
          livroId: null,
          capitulos: normalizarCapitulos(valor),
          origem: chave,
        });
      }
    }
  }
  return candidatos.filter((c) => Object.keys(c.capitulos).length > 0);
}

// ---------------------------------------------------------------------------
// 5) Gravação de um arquivo de livro
// ---------------------------------------------------------------------------
function gravarLivro(pasta, livro, capitulos, verboso) {
  const numeros = Object.keys(capitulos).map(Number).sort((a, b) => a - b);
  const ordenado = {};
  for (const n of numeros) ordenado[String(n)] = capitulos[String(n)];
  const dados = { livro_id: Number(livro.id), slug: livro.slug, capitulos: ordenado };
  writeFileSync(join(pasta, `${livro.slug}.json`), `${JSON.stringify(dados, null, 2)}\n`, 'utf8');
  const totalVersiculos = numeros.reduce((s, n) => s + ordenado[String(n)].length, 0);
  console.log(
    `   ${livro.slug}.json  ← ${livro.nome} (${numeros.length} capítulo${numeros.length > 1 ? 's' : ''}, ${totalVersiculos} versículos)`,
  );
  if (verboso) {
    for (const n of numeros) console.log(`      cap ${n}: ${ordenado[String(n)].length} versículos`);
  }
  return { capitulos: numeros.length, versiculos: totalVersiculos };
}
// ---------------------------------------------------------------------------
// 6) Programa principal
// ---------------------------------------------------------------------------
async function main() {
  const opts = lerArgumentos(process.argv.slice(2));
  if (opts.ajuda) {
    console.log(textoAjuda.trim());
    return 0;
  }
  if (!opts.entrada) {
    console.error('[erro] informe a entrada: --entrada=ARQ.json (veja --ajuda)');
    return 1;
  }
  const inicio = Date.now();
  const caminhoEntrada = resolve(opts.entrada);
  if (!existsSync(caminhoEntrada)) {
    console.error(`[erro] arquivo de entrada não encontrado: ${caminhoEntrada}`);
    return 1;
  }

  const pastaSaida = resolve(opts.saida);
  mkdirSync(pastaSaida, { recursive: true });

  const catalogo = carregarCatalogo(resolve(opts.catalogo));
  const dados = JSON.parse(readFileSync(caminhoEntrada, 'utf8'));
  let candidatos = extrairLivros(dados);

  console.log(`entrada : ${caminhoEntrada}`);
  console.log(`saída   : ${pastaSaida}`);
  console.log(`catálogo: ${resolve(opts.catalogo)} (${catalogo.livros.length} livros)`);
  console.log(`encontrados: ${candidatos.length} livro(s) com versículos\n`);

  if (opts.limite && candidatos.length > opts.limite) {
    console.log(`[--limite=${opts.limite}] processando apenas os ${opts.limite} primeiros.\n`);
    candidatos = candidatos.slice(0, opts.limite);
  }

  // Resolve o slug ANTES de gravar, para poder avisar sobre os não mapeados.
  const resolvidos = [];
  const naoMapeados = [];
  for (const c of candidatos) {
    let livro = null;
    if (c.livroId) {
      livro = catalogo.livros.find((l) => Number(l.id) === c.livroId) || null;
      if (!livro) {
        naoMapeados.push({ pistas: c.pistas, motivo: `livro_id ${c.livroId} não existe` });
        continue;
      }
    } else {
      livro = acharLivro(catalogo, ...c.pistas);
      if (!livro) {
        const caps = Object.keys(c.capitulos).length;
        naoMapeados.push({ pistas: c.pistas, motivo: `${caps} capítulo(s) — nome fora dos 66 livros` });
        continue;
      }
    }
    resolvidos.push({ livro, capitulos: c.capitulos });
  }

  if (naoMapeados.length) {
    console.warn(`[aviso] ${naoMapeados.length} entrada(s) NÃO mapeada(s) — nada foi escrito para elas:`);
    for (const n of naoMapeados) {
      console.warn(`   • "${n.pistas.filter(Boolean).join(' / ') || '(sem pistas)'}" → ${n.motivo}`);
    }
    console.warn('     Dica: confira data/livros.json (nome/abrev) para achar o slug correto.\n');
  }

  let escritos = 0;
  let totalCapitulos = 0;
  let totalVersiculos = 0;
  const totalLotes = Math.max(1, Math.ceil(resolvidos.length / LOTE_LIVROS));
  for (let i = 0; i < resolvidos.length; i += LOTE_LIVROS) {
    const lote = resolvidos.slice(i, i + LOTE_LIVROS);
    console.log(`lote ${Math.floor(i / LOTE_LIVROS) + 1}/${totalLotes}:`);
    for (const { livro, capitulos } of lote) {
      const r = gravarLivro(pastaSaida, livro, capitulos, opts.verboso);
      escritos += 1;
      totalCapitulos += r.capitulos;
      totalVersiculos += r.versiculos;
    }
    await ceder(); // devolve o controle ao event loop entre lotes
  }

  console.log('\n── Resumo ──────────────────────────────────────────────────────────────');
  console.log(`   arquivos gravados   : ${escritos} em ${pastaSaida}`);
  console.log(`   capítulos           : ${totalCapitulos}`);
  console.log(`   versículos          : ${totalVersiculos}`);
  console.log(`   não mapeados        : ${naoMapeados.length}`);
  console.log(`   tempo               : ${((Date.now() - inicio) / 1000).toFixed(2)} s`);
  console.log('────────────────────────────────────────────────────────────────────────');
  if (!escritos) {
    console.error('[erro] nada foi gravado — verifique o formato da entrada (veja --ajuda).');
    return 1;
  }
  return 0;
}

main()
  .then((codigo) => process.exit(codigo))
  .catch((erro) => {
    console.error(`\n[erro] ${erro.message}`);
    process.exit(1);
  });
