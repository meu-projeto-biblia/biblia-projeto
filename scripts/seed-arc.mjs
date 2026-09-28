#!/usr/bin/env node
/**
 * ============================================================================
 *  scripts/seed-arc.mjs — popula o Supabase com a amostra ARC
 *
 *  Lê  data/amostra-arc.json  (ou --arquivo=...) e faz UPSERT via REST do
 *  Supabase (PostgREST + fetch nativo). Sem dependências externas.
 *
 *  Tabelas e on_conflict usados:
 *    livros            → on_conflict=id          (66 livros de data/livros.json)
 *    versiculos        → on_conflict=livro_id,capitulo,numero
 *    referencias       → on_conflict=versiculo_origem_id,tipo,rotulo
 *    textus_receptus   → on_conflict=livro_id,capitulo,numero
 *
 *  Sem SUPABASE_URL + (SUPABASE_SECRET_KEY | SUPABASE_SERVICE_KEY) o script
 *  imprime as instruções e SAI COM CÓDIGO 0 (nada foi feito, nada quebrou).
 *
 *  Uso:
 *    node scripts/seed-arc.mjs --dry-run          # valida e conta, sem rede
 *    node scripts/seed-arc.mjs                    # envia de verdade
 *    node scripts/seed-arc.mjs --arquivo=outro.json --lote=250
 * ============================================================================
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, '..');

/** Lote padrão exigido pelo projeto (500 registros por requisição). */
const LOTE_PADRAO = 500;
/** Tipos permitidos pela constraint `referencias.tipo` (schema.sql). */
const TIPOS_REFERENCIA = new Set(['cruzada', 'profecia', 'paralelo', 'nota', 'harmonia']);
/** Cabeçalho que transforma POST em UPSERT (merge em conflito). */
const PREFER_UPSERT = 'resolution=merge-duplicates,return=minimal';

// ---------------------------------------------------------------------------
// 1) Linha de comando
// ---------------------------------------------------------------------------
function lerArgumentos(argv) {
  const opts = {
    arquivo: join(RAIZ, 'data', 'amostra-arc.json'),
    catalogoLivros: join(RAIZ, 'data', 'livros.json'),
    lote: LOTE_PADRAO,
    dryRun: false,
    comLivros: true,
    comVersiculos: true,
    verboso: false,
    ajuda: false,
  };
  for (const arg of argv) {
    if (arg === '--dry-run' || arg === '--simular') opts.dryRun = true;
    else if (arg === '--sem-livros') opts.comLivros = false;
    else if (arg === '--sem-versiculos') opts.comVersiculos = false;
    else if (arg === '--verbose' || arg === '-v') opts.verboso = true;
    else if (arg === '--ajuda' || arg === '-h' || arg === '--help') opts.ajuda = true;
    else if (arg.startsWith('--arquivo=')) opts.arquivo = arg.slice('--arquivo='.length);
    else if (arg.startsWith('--livros=')) opts.catalogoLivros = arg.slice('--livros='.length);
    else if (arg.startsWith('--lote=')) {
      const n = Number(arg.slice('--lote='.length));
      if (Number.isInteger(n) && n > 0) opts.lote = n;
    } else if (arg.trim()) {
      console.warn(`[aviso] argumento ignorado: ${arg}`);
    }
  }
  return opts;
}

const textoAjuda = `
scripts/seed-arc.mjs — popula o Supabase (livros, versiculos, referencias, textus_receptus)

  node scripts/seed-arc.mjs [opções]

Opções
  --arquivo=CAMINHO   JSON de entrada (padrão: data/amostra-arc.json)
  --livros=CAMINHO    catálogo dos 66 livros (padrão: data/livros.json)
  --lote=N            registros por requisição (padrão: ${LOTE_PADRAO})
  --dry-run           valida e conta tudo, sem tocar na rede
  --sem-livros        não reenvia os metadados dos 66 livros
  --verbose           detalha cada lote enviado
  -h, --help          esta ajuda

Credenciais (somente para envio real)
  SUPABASE_URL=https://<ref>.supabase.co
  SUPABASE_SECRET_KEY=sb_secret_...   (ou SUPABASE_SERVICE_KEY=...)

  A chave secreta ignora o RLS: use apenas em máquina/CI confiável.
  Nunca coloque a secret key no frontend (lá vai apenas a anon key).
`;
// ---------------------------------------------------------------------------
// 2) Variáveis de ambiente (process.env + .env/.env.local, se existirem)
// ---------------------------------------------------------------------------
/** Parser mínimo de .env — não inventa valor nenhum, só lê o que já existe. */
function lerArquivoEnv(caminho) {
  const bruto = {};
  if (!existsSync(caminho)) return bruto;
  for (const linha of readFileSync(caminho, 'utf8').split(/\r?\n/)) {
    const t = linha.trim();
    if (!t || t.startsWith('#')) continue;
    const igual = t.indexOf('=');
    if (igual < 1) continue;
    const chave = t.slice(0, igual).trim().replace(/^export\s+/, '');
    let valor = t.slice(igual + 1).trim();
    const entreAspas =
      (valor.startsWith('"') && valor.endsWith('"')) ||
      (valor.startsWith("'") && valor.endsWith("'"));
    if (entreAspas) valor = valor.slice(1, -1);
    bruto[chave] = valor;
  }
  return bruto;
}

/** Credenciais do seed: URL do projeto + chave SECRETA (service role). */
function carregarCredenciais() {
  const env = {
    ...lerArquivoEnv(join(RAIZ, '.env')),
    ...lerArquivoEnv(join(RAIZ, '.env.local')),
    ...process.env,
  };
  // A URL é pública: aceitamos o alias VITE_SUPABASE_URL como atalho.
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL || '';
  // A chave precisa ser SECRETA: a anon key não tem permissão de escrita.
  const chave = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '';
  return { url: String(url).replace(/\/+$/, ''), chave: String(chave).trim() };
}

const instrucoesSemCredenciais = `
── Seed NAO executado: faltam credenciais do Supabase ────────────────────────
Nada foi enviado e nenhum dado foi alterado (codigo de saida 0).

1) Pegue a chave SECRETA do projeto:
     Supabase > Project Settings > API keys > "Secret keys" (sb_secret_...)
     (a antiga "service_role" tambem funciona como SUPABASE_SERVICE_KEY)

2) Exporte as variaveis (ou escreva-as em .env.local, que ja esta no .gitignore):

     export SUPABASE_URL="https://SEU-PROJETO.supabase.co"
     export SUPABASE_SECRET_KEY="sb_secret_COLE_A_CHAVE_AQUI"

3) Confira o que sera enviado, sem tocar na rede:

     node scripts/seed-arc.mjs --dry-run

4) Envie de verdade:

     node scripts/seed-arc.mjs

Aviso: a secret key ignora o RLS — use so no terminal/CI, nunca no frontend.
──────────────────────────────────────────────────────────────────────────────
`;
// ---------------------------------------------------------------------------
// 3) Catálogo dos 66 livros e resolução de rótulos ("Jo 3:16", "1Co 15:45")
// ---------------------------------------------------------------------------
/** Remove acentos, baixa a caixa e tira espaços/pontos: "Êx" → "ex". */
function normalizar(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s.·]/g, '')
    .trim();
}

function carregarCatalogo(caminho) {
  const livros = JSON.parse(readFileSync(caminho, 'utf8'));
  if (!Array.isArray(livros) || !livros.length) {
    throw new Error(`catálogo inválido (esperado array de livros): ${caminho}`);
  }
  // Duas tabelas: a exata (sensível a acento) resolve "Jo" vs "Jó";
  // a normalizada é o plano B para quem digita "Ex" em vez de "Êx".
  const exata = new Map();
  const aproximada = new Map();
  const ambiguidades = [];
  for (const l of livros) {
    for (const chave of [l.slug, l.nome, l.abreviacao]) {
      if (chave && !exata.has(String(chave))) exata.set(String(chave), l);
      const n = normalizar(chave);
      if (!n) continue;
      const jaTem = aproximada.get(n);
      if (jaTem && jaTem.id !== l.id) ambiguidades.push(`${n} → ${jaTem.abreviacao}/${l.abreviacao}`);
      else aproximada.set(n, l);
    }
  }
  return { livros, exata, aproximada, ambiguidades };
}

/** Acha o livro de um rótulo: tentativa exata e, depois, sem acento. */
function acharLivro(catalogo, bruto) {
  const chave = String(bruto || '').trim();
  if (!chave) return null;
  if (catalogo.exata.has(chave)) return catalogo.exata.get(chave);
  const semPonto = chave.replace(/\.$/, '');
  if (catalogo.exata.has(semPonto)) return catalogo.exata.get(semPonto);
  const n = normalizar(chave);
  if (catalogo.aproximada.has(n)) return catalogo.aproximada.get(n);
  // "1 Jo 3:16" (com espaço depois do número) → junta o prefixo numérico.
  const juntado = n.replace(/^(\d)[\s]?/, '$1');
  return catalogo.aproximada.get(juntado) || null;
}

/**
 * Converte "Jo 3:16", "Rm 5:8; Ef 2:8", "Mt 19:4-5" em posições do banco.
 * Devolve TODAS as tentativas; quem chama escolhe a primeira que existir.
 */
function interpretarRotulo(catalogo, rotulo) {
  const partes = String(rotulo || '').split(/[;,]/);
  const achados = [];
  for (const parte of partes) {
    const m = parte.trim().match(/^(\d?\s*[^\d:]+?)\s*\.?\s*(\d+)\s*[:.]\s*(\d+)/);
    if (!m) continue;
    const livro = acharLivro(catalogo, m[1]);
    if (!livro) {
      achados.push({ livro: null, nome: m[1].trim(), capitulo: Number(m[2]), numero: Number(m[3]) });
      continue;
    }
    achados.push({ livro, nome: livro.nome, capitulo: Number(m[2]), numero: Number(m[3]) });
  }
  return achados;
}

/** Monta a chave do mapa de versículos: "43:3:16". */
const chavePosicao = (livroId, capitulo, numero) => `${Number(livroId)}:${Number(capitulo)}:${Number(numero)}`;
// ---------------------------------------------------------------------------
// 4) Preparo + validação dos registros (roda igual no --dry-run e no envio)
// ---------------------------------------------------------------------------
/**
 * Transforma a amostra em listas prontas para o PostgREST, validando tudo.
 * @returns {{lotes:object, problemas:string[], resumo:object}}
 */
function prepararRegistros(amostra, catalogo) {
  const problemas = [];
  const versiculos = [];
  const referencias = [];
  const textus = [];
  const livrosVistos = new Set();
  const contagemPorCapitulo = [];

  for (const livro of amostra.livros || []) {
    const id = Number(livro.livro_id ?? livro.livroId);
    const meta = catalogo.livros.find((l) => Number(l.id) === id);
    if (!meta) {
      problemas.push(`livro_id ${id} não existe nos 66 livros (slug "${livro.slug}")`);
      continue;
    }
    if (livro.slug && livro.slug !== meta.slug) {
      problemas.push(`slug divergente: "${livro.slug}" no JSON x "${meta.slug}" no catálogo (id ${id})`);
    }
    livrosVistos.add(id);

    const capitulos = livro.capitulos || {};
    for (const [capBruto, lista] of Object.entries(capitulos)) {
      const capitulo = Number(capBruto);
      if (!Number.isInteger(capitulo) || capitulo < 1) {
        problemas.push(`${meta.slug}: capítulo inválido "${capBruto}"`);
        continue;
      }
      if (!Array.isArray(lista) || !lista.length) {
        problemas.push(`${meta.slug} ${capitulo}: capítulo vazio`);
        continue;
      }
      const numeros = lista.map((v, i) => Number(v.numero ?? i + 1));
      numeros.forEach((n, i) => {
        if (n !== i + 1) {
          problemas.push(`${meta.slug} ${capitulo}: numeração fora de sequência em "${n}" (esperado ${i + 1})`);
        }
      });
      for (const v of lista) {
        const numero = Number(v.numero);
        const texto = String(v.texto ?? '').trim();
        if (!texto) problemas.push(`${meta.slug} ${capitulo}:${numero}: texto vazio`);
        const titulo = v.titulo_subtitulo == null ? null : String(v.titulo_subtitulo).trim() || null;
        versiculos.push({
          livro_id: id,
          capitulo,
          numero,
          texto,
          titulo_subtitulo: titulo,
          paragrafo: Boolean(v.paragrafo),
        });
      }
      contagemPorCapitulo.push({ livro_id: id, slug: meta.slug, capitulo, versiculos: lista.length });
    }
  }

  for (const r of amostra.referencias || []) {
    const tipo = String(r.tipo || 'cruzada');
    if (!TIPOS_REFERENCIA.has(tipo)) {
      problemas.push(`referência "${r.rotulo}": tipo "${tipo}" fora da constraint do schema`);
    }
    const peso = r.peso == null ? 100 : Number(r.peso);
    if (!(peso >= 0 && peso <= 1000)) problemas.push(`referência "${r.rotulo}": peso ${peso} fora de 0..1000`);
    if (!r.rotulo) problemas.push(`referência em ${r.livro_id}:${r.capitulo}:${r.versiculo ?? r.numero} sem rótulo`);
    referencias.push({
      origem: chavePosicao(r.livro_id, r.capitulo, r.versiculo ?? r.numero),
      tipo,
      rotulo: String(r.rotulo || ''),
      descricao: r.descricao == null ? null : String(r.descricao),
      peso,
      destino: interpretarRotulo(catalogo, r.rotulo),
    });
  }

  for (const t of amostra.textus || []) {
    if (!(t.texto_grego || t.grego)) problemas.push(`textus ${t.livro_id}:${t.capitulo}:${t.versiculo ?? t.numero} sem texto grego`);
    if (t.strong_codes != null && !Array.isArray(t.strong_codes)) {
      problemas.push(`textus ${t.livro_id}:${t.capitulo}:${t.versiculo ?? t.numero}: strong_codes deve ser array`);
    }
    textus.push({
      origem: chavePosicao(t.livro_id, t.capitulo, t.versiculo ?? t.numero),
      livro_id: Number(t.livro_id),
      capitulo: Number(t.capitulo),
      versiculo: Number(t.versiculo ?? t.numero),
      texto_grego: String(t.texto_grego || t.grego || ''),
      transliteracao: t.transliteracao == null ? null : String(t.transliteracao),
      traducao_literal: t.traducao_literal == null ? null : String(t.traducao_literal),
      strong_codes: Array.isArray(t.strong_codes) ? t.strong_codes : [],
      variante: t.variante == null ? null : String(t.variante),
      fonte: t.fonte == null ? null : String(t.fonte),
    });
  }

  const resumo = {
    livros: livrosVistos.size,
    versiculos: versiculos.length,
    referencias: referencias.length,
    textus: textus.length,
    contagemPorCapitulo,
  };
  return { versiculos, referencias, textus, problemas, resumo };
}

/** Divide um array em lotes de tamanho fixo (últimos lotes menores). */
function emLotes(itens, tamanho) {
  const lotes = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return lotes;
}
// ---------------------------------------------------------------------------
// 5) Cliente REST mínimo (PostgREST)
// ---------------------------------------------------------------------------
function criarCliente({ url, chave }) {
  const cabecalhosBase = {
    apikey: chave,
    Authorization: `Bearer ${chave}`,
    'Content-Type': 'application/json',
  };

  /** GET paginado (usado só para montar o mapa de versiculos → id). */
  async function selecionar(tabela, params) {
    const busca = new URLSearchParams(params);
    const res = await fetch(`${url}/rest/v1/${tabela}?${busca}`, { headers: cabecalhosBase });
    if (!res.ok) {
      const corpo = await res.text().catch(() => '');
      throw new Error(`GET ${tabela} → HTTP ${res.status}: ${corpo.slice(0, 300)}`);
    }
    return res.json();
  }

  /** UPSERT em lote. `onConflict` vira ?on_conflict=... no PostgREST. */
  async function upsert(tabela, linhas, onConflict) {
    const busca = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
    for (let tentativa = 1; tentativa <= 4; tentativa += 1) {
      const res = await fetch(`${url}/rest/v1/${tabela}${busca}`, {
        method: 'POST',
        headers: { ...cabecalhosBase, Prefer: PREFER_UPSERT },
        body: JSON.stringify(linhas),
      });
      if (res.ok) return;
      const corpo = await res.text().catch(() => '');
      const passageiro = res.status === 429 || res.status >= 500;
      if (!passageiro || tentativa === 4) {
        throw new Error(`POST ${tabela} → HTTP ${res.status}: ${corpo.slice(0, 400)}`);
      }
      const espera = 500 * 2 ** (tentativa - 1);
      console.warn(`   ↳ HTTP ${res.status}; nova tentativa em ${espera} ms…`);
      await new Promise((r) => setTimeout(r, espera));
    }
  }

  return { selecionar, upsert };
}

/** Envia uma tabela em lotes, imprimindo o progresso de cada lote. */
async function enviarEmLotes(cliente, { tabela, linhas, onConflict, lote, verboso, remover = [] }) {
  if (!linhas.length) return 0;
  const lotes = emLotes(linhas, lote);
  let enviados = 0;
  for (let i = 0; i < lotes.length; i += 1) {
    const limpos = lotes[i].map((linha) => {
      const copia = { ...linha };
      for (const campo of remover) delete copia[campo];
      return copia;
    });
    await cliente.upsert(tabela, limpos, onConflict);
    enviados += limpos.length;
    console.log(`   ${tabela.padEnd(17)} lote ${i + 1}/${lotes.length} — ${limpos.length} registros ✔`);
    if (verboso && i === 0) console.log(`   ↳ amostra: ${JSON.stringify(limpos[0]).slice(0, 160)}…`);
  }
  return enviados;
}

// ---------------------------------------------------------------------------
// 6) Mapa (livro_id, capitulo, numero) → id, para ligar referências e textus
// ---------------------------------------------------------------------------
async function montarMapaDeVersiculos(cliente, livrosIds, verboso) {
  const mapa = new Map();
  const filtro = [...livrosIds].join(',');
  const tamanho = 1000;
  for (let inicio = 0; ; inicio += tamanho) {
    const linhas = await cliente.selecionar('versiculos', {
      select: 'id,livro_id,capitulo,versiculo', // nomes da diretriz (pós-migration)
      livro_id: `in.(${filtro})`,
      order: 'livro_id,capitulo,versiculo',
      offset: String(inicio),
      limit: String(tamanho),
    });
    for (const l of linhas) mapa.set(chavePosicao(l.livro_id, l.capitulo, l.versiculo), l.id);
    if (verboso) console.log(`   ↳ mapa de versículos: +${linhas.length} (total ${mapa.size})`);
    if (linhas.length < tamanho) break;
  }
  return mapa;
}
// ---------------------------------------------------------------------------
// 7) Programa principal
// ---------------------------------------------------------------------------
function imprimirResumo({ resumo, metodo, credenciais, dryRun }) {
  const porLivro = new Map();
  for (const c of resumo.contagemPorCapitulo) {
    if (!porLivro.has(c.slug)) porLivro.set(c.slug, []);
    porLivro.get(c.slug).push(`${c.capitulo}→${c.versiculos}`);
  }
  console.log('\n── Resumo ──────────────────────────────────────────────────────────────');
  console.log(`   modo                : ${dryRun ? 'DRY-RUN (nada foi enviado)' : metodo}`);
  if (!dryRun) console.log(`   projeto             : ${credenciais.url}`);
  console.log(`   livros              : ${resumo.livros}`);
  console.log(`   versículos          : ${resumo.versiculos}`);
  for (const [slug, caps] of porLivro) {
    const total = resumo.contagemPorCapitulo
      .filter((c) => c.slug === slug)
      .reduce((s, c) => s + c.versiculos, 0);
    console.log(`     • ${slug.padEnd(9)} capítulos ${caps.join(', ')} = ${total}`);
  }
  console.log(`   referências         : ${resumo.referencias}`);
  console.log(`   textus receptus     : ${resumo.textus}`);
  console.log('────────────────────────────────────────────────────────────────────────');
}

async function main() {
  const opts = lerArgumentos(process.argv.slice(2));
  if (opts.ajuda) {
    console.log(textoAjuda.trim());
    return 0;
  }
  const inicio = Date.now();

  // ---- entrada -----------------------------------------------------------
  const caminhoEntrada = resolve(opts.arquivo);
  if (!existsSync(caminhoEntrada)) {
    console.error(`[erro] arquivo não encontrado: ${caminhoEntrada}`);
    return 1;
  }
  const amostra = JSON.parse(readFileSync(caminhoEntrada, 'utf8'));
  const catalogo = carregarCatalogo(resolve(opts.catalogoLivros));

  console.log(`entrada : ${caminhoEntrada}`);
  console.log(`catálogo: ${resolve(opts.catalogoLivros)} (${catalogo.livros.length} livros)`);
  if (catalogo.ambiguidades.length) {
    console.log(`[info] abreviações ambíguas sem acento: ${catalogo.ambiguidades.join(', ')}`);
  }

  const { versiculos, referencias, textus, problemas, resumo } = prepararRegistros(amostra, catalogo);

  // ---- validação ---------------------------------------------------------
  if (problemas.length) {
    console.error(`\n[erro] ${problemas.length} problema(s) de validação:`);
    for (const p of problemas.slice(0, 40)) console.error(`   • ${p}`);
    if (problemas.length > 40) console.error(`   … e mais ${problemas.length - 40}`);
    return 1;
  }
  // ---- modo simulação ----------------------------------------------------
  if (opts.dryRun) {
    console.log('\n[dry-run] validação concluída. Nenhuma requisição será feita.');
    console.log(`   lote configurado    : ${opts.lote} registros por requisição`);
    console.log(`   lotes de versículos : ${emLotes(versiculos, opts.lote).length}`);
    console.log(`   lotes de referências: ${emLotes(referencias, opts.lote).length}`);
    console.log(`   lotes de textus     : ${emLotes(textus, opts.lote).length}`);
    console.log('   rótulos das referências (origem → rótulo → destino):');
    for (const r of referencias) {
      const alvo = r.destino.length
        ? r.destino.map((d) => (d.livro ? `${d.nome} ${d.capitulo}:${d.numero}` : `?? ${d.nome}`)).join(' | ')
        : 'não interpretável';
      console.log(`     • ${r.origem} → ${r.rotulo} → ${alvo}`);
    }
    imprimirResumo({ resumo, metodo: 'dry-run', credenciais: { url: '—' }, dryRun: true });
    console.log(`[ok] ${caminhoEntrada} está consistente (${Date.now() - inicio} ms).`);
    return 0;
  }

  // ---- credenciais -------------------------------------------------------
  const credenciais = carregarCredenciais();
  if (!credenciais.url || !credenciais.chave) {
    console.log(instrucoesSemCredenciais);
    return 0; // exigência do projeto: sair com código 0, sem erro
  }
  if (!/^https?:\/\/.+/i.test(credenciais.url)) {
    console.error('[erro] SUPABASE_URL inválida (ex.: https://ref.supabase.co)');
    return 1;
  }

  const cliente = criarCliente(credenciais);
  console.log(`\nenviando para ${credenciais.url} (lotes de ${opts.lote})…`);

  // 7.1) livros — os 66 metadados vêm do catálogo canônico
  if (opts.comLivros) {
    await enviarEmLotes(cliente, {
      tabela: 'livros',
      linhas: catalogo.livros.map((l) => ({
        id: Number(l.id),
        slug: l.slug,
        nome: l.nome,
        abreviacao: l.abreviacao,
        testamento: l.testamento,
        total_capitulos: Number(l.total_capitulos),
        ordem: Number(l.ordem),
      })),
      onConflict: 'id',
      lote: opts.lote,
      verboso: opts.verboso,
    });
  } else {
    console.log('   livros            (pulado por --sem-livros)');
  }

  // 7.2) versículos
  if (opts.comVersiculos) {
    await enviarEmLotes(cliente, {
      tabela: 'versiculos',
      linhas: versiculos,
      onConflict: 'livro_id,capitulo,versiculo',
      lote: opts.lote,
      verboso: opts.verboso,
    });
  } else {
    console.log('   versículos          (pulado por --sem-versiculos)');
  }
  // 7.3) referências e textus: resolvem o id depois do upsert
  const livrosIds = new Set([
    ...versiculos.map((v) => v.livro_id),
    ...referencias.map((r) => Number(String(r.origem).split(':')[0])),
    ...textus.map((t) => t.livro_id),
    ...referencias.flatMap((r) => r.destino.filter((d) => d.livro).map((d) => Number(d.livro.id))),
  ]);
  let mapa = new Map();
  if (referencias.length || textus.length) {
    console.log(`   resolvendo ids de versículos (livros ${[...livrosIds].join(', ')})…`);
    mapa = await montarMapaDeVersiculos(cliente, livrosIds, opts.verboso);
  }

  let refsSemDestino = 0;
  const linhasReferencias = referencias.map((r) => {
    const destino = r.destino.find((d) => d.livro && mapa.has(chavePosicao(d.livro.id, d.capitulo, d.numero)));
    if (!destino) refsSemDestino += 1;
    return {
      versiculo_origem_id: mapa.get(r.origem) ?? null,
      tipo: r.tipo,
      rotulo: r.rotulo,
      versiculo_destino_id: destino
        ? mapa.get(chavePosicao(destino.livro.id, destino.capitulo, destino.numero))
        : null,
      descricao: r.descricao,
      peso: r.peso,
    };
  });
  if (refsSemDestino) {
    console.log(
      `   [aviso] ${refsSemDestino} referência(s) com destino fora do banco (destino_versiculo_id = null).`,
    );
  }
  await enviarEmLotes(cliente, {
    tabela: 'referencias',
    linhas: linhasReferencias,
    onConflict: 'versiculo_origem_id,tipo,rotulo',
    lote: opts.lote,
    verboso: opts.verboso,
  });

  const linhasTextus = textus.map((t) => {
    const { origem, ...resto } = t;
    const id = mapa.get(origem);
    return id ? { versiculo_id: id, ...resto } : resto; // sem id, mantém só a posição
  });
  await enviarEmLotes(cliente, {
    tabela: 'textus_receptus',
    linhas: linhasTextus,
    onConflict: 'livro_id,capitulo,versiculo',
    lote: opts.lote,
    verboso: opts.verboso,
  });

  imprimirResumo({ resumo, metodo: 'supabase (upsert)', credenciais, dryRun: false });
  console.log(`[ok] seed concluído em ${((Date.now() - inicio) / 1000).toFixed(1)} s.`);
  console.log('     Confira no SQL Editor: select count(*) from public.versiculos;');
  return 0;
}

main()
  .then((codigo) => process.exit(codigo))
  .catch((erro) => {
    console.error(`\n[erro] ${erro.message}`);
    process.exit(1);
  });
