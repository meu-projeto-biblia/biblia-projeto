/**
 * ============================================================================
 *  baixar-ccb-1948.mjs — importa a ARC **1948** (a edição usada pela CCB)
 *  direto do leitor oficial (bibliaccb.com.br), capítulo por capítulo.
 *
 *  Por que existe: a ARC 1948 difere da 1995/2009 em redação e pontuação
 *  (ex.: Gn 1:1 “NO princípio criou Deus os céus e a terra.” **sem vírgula**,
 *  enquanto a 2009 escreve “No princípio, criou Deus…”). O app da CCB usa a 1948.
 *
 *  Uso:
 *    node scripts/baixar-ccb-1948.mjs [--limite=3] [--delay=400] [--forcar]
 *                                     [--pagina=gen/1] [--saida=public/data/livros]
 *
 *  Saída: public/data/livros/<slug>.json no formato interno do app
 *         { livro_id, slug, nome, fonte, capitulos: { "1": [ {numero,texto,titulo_subtitulo,paragrafo} ] } }
 *
 *  • Retomável: pula livros já gravados (use --forcar para refazer).
 *  • Educado: 400 ms entre requisições + User-Agent identificado.
 *  • Perícopes: os blocos centralizados (`versicle-description` com
 *    `text-align: center`) viram `titulo_subtitulo` do versículo seguinte.
 * ============================================================================
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, '..');
const SITE = 'https://www.bibliaccb.com.br';
const UA = 'ProjetoBiblia/1.0 (+PWA pessoal de leitura; contato: usuario local)';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);

const saida = resolve(RAIZ, String(args.saida || join('public', 'data', 'livros')));
const limite = Number(args.limite || 0);
const delay = Math.max(120, Number(args.delay || 400));
const forcar = Boolean(args.forcar);
const paginaDebug = args.pagina ? String(args.pagina) : null;

/** Slugs do leitor da CCB, na ordem canônica (1..66). */
const SLUGS = [
  'gen', 'ex', 'lev', 'num', 'deut', 'jos', 'jui', 'rute', '1sam', '2sam',
  '1reis', '2reis', '1cron', '2cron', 'esd', 'neem', 'ester', 'jo', 'sal', 'prov',
  'ecl', 'cant', 'is', 'jer', 'lam', 'ez', 'dan', 'os', 'joel', 'amos',
  'ob', 'jon', 'miq', 'na', 'hab', 'sof', 'ag', 'zac', 'mal', 'mat',
  'mac', 'luc', 'joao', 'at', 'rom', '1cor', '2cor', 'gal', 'ef', 'flp',
  'col', '1tess', '2tess', '1tim', '2tim', 'tito', 'flm', 'heb', 'tiago', '1ped',
  '2ped', '1joao', '2joao', '3joao', 'jud', 'apoc',
];

const CATALOGO = JSON.parse(readFileSync(join(RAIZ, 'data', 'livros.json'), 'utf8'));
if (SLUGS.length !== CATALOGO.length) {
  console.error('✖ Lista de slugs fora do tamanho do catálogo (66).');
  process.exit(1);
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/** Regex de tag que respeita `>` dentro de valores de atributo. */
const TAG_DIV = /<div\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gs;

const ENTIDADES = [
  ['&nbsp;', ' '], ['&amp;', '&'], ['&lt;', '<'], ['&gt;', '>'],
  ['&quot;', '"'], ['&#39;', "'"], ['&apos;', "'"], ['&hellip;', '…'],
];

/** Limpa HTML e entidades (sem mexer em tipografia). */
export function limparTexto(bruto) {
  let t = String(bruto ?? '');
  t = t.replace(/<[^>]+>/g, ' ');
  ENTIDADES.forEach(([e, c]) => {
    t = t.split(e).join(c);
  });
  return t.replace(/\s+/g, ' ').trim();
}

/**
 * Normaliza a tipografia da ARC impressa:
 *  • 1ª palavra em CAIXA ALTA (marca de início de parágrafo) → Capitalizada,
 *    preservando o nome divino em maiúsculas (SENHOR/DEUS…), que é intencional;
 *  • remove selos de similaridade que o leitor insere ao final (“(57%)”).
 */
export function normalizarTipografia(texto) {
  const semSelo = String(texto ?? '').replace(/\s*\(\s*\d{1,3}\s*%\s*\)\s*$/, '');
  return semSelo.replace(/^([A-ZÀ-ÞÇ]{2,})\b/, (palavra) =>
    ['SENHOR', 'DEUS', 'JESUS', 'CRISTO', 'ESPÍRITO', 'SENHORA'].includes(palavra)
      ? palavra
      : palavra[0] + palavra.slice(1).toLowerCase(),
  );
}

/** Extrai versículos e perícopes de uma página de capítulo. */
export function parsearCapitulo(html) {
  const versiculos = [];
  let pericopePendente = null;

  for (const m of html.matchAll(TAG_DIV)) {
    const attrs = m[1] || '';
    if (!attrs.includes('versicle-description')) continue;

    const numeroAttr = /data-number="(\d+)"/.exec(attrs);
    const centrado = /text-align:\s*center/.test(attrs);
    const fimDaTag = m.index + m[0].length;
    const fimDoBloco = html.indexOf('</div>', fimDaTag);
    let corpo = fimDoBloco > 0 ? html.slice(fimDaTag, fimDoBloco) : '';
    // Descarta widgets internos (spinner de dicionário/resultados).
    corpo = corpo.split(/<div class="loadeds"|<div class="results"/)[0];

    const paragrafoNumero = /<p>(\d+)<\/p>/.exec(corpo);
    const ehVersiculo = !centrado && Boolean(paragrafoNumero);
    const texto = limparTexto(corpo);

    if (ehVersiculo) {
      const numero = Number(paragrafoNumero[1] || (numeroAttr ? numeroAttr[1] : 0));
      versiculos.push({
        numero,
        texto: normalizarTipografia(texto.replace(/^\d+\s+/, '')),
        titulo_subtitulo: pericopePendente,
        paragrafo: Boolean(pericopePendente),
      });
      pericopePendente = null;
    } else if (centrado && numeroAttr) {
      const titulo = limparTexto(corpo);
      if (titulo) pericopePendente = pericopePendente ? `${pericopePendente} — ${titulo}` : titulo;
    }
  }

  return versiculos.filter((v) => v.numero > 0 && v.texto).sort((a, b) => a.numero - b.numero);
}

/** Baixa e parseia um capítulo do leitor oficial (com detecção de bloqueio). */
async function buscarCapitulo(slug, capitulo) {
  const url = `${SITE}/livro/${slug}/${capitulo}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${url}`);
  const html = await res.text();

  // Página “shell” (intersticial/limite de requisições) não tem os blocos de versículo.
  if (!html.includes('versicle-description')) {
    throw new Error(`página sem versículos (possível bloqueio do site) em ${url}`);
  }
  const versiculos = parsearCapitulo(html);
  if (!versiculos.length) throw new Error(`nenhum versículo reconhecido em ${url}`);
  return versiculos;
}

/** Baixa um capítulo com tentativas e espera crescente (backoff). */
async function buscarComBackoff(slug, capitulo, tentativas = 4) {
  let ultimoErro = '';
  for (let t = 1; t <= tentativas; t += 1) {
    try {
      return await buscarCapitulo(slug, capitulo);
    } catch (erro) {
      ultimoErro = erro.message;
      await dormir(1500 * t * t); // 1,5s → 6s → 13,5s → 24s
    }
  }
  throw new Error(ultimoErro);
}

/**
 * Gabarito de contagem por capítulo — `data/gabarito-versoes.json` (9,5 KB).
 *
 * Substitui a antiga dependência de uma base de terceiros (edição 2009, hoje
 * descartada): o gabarito é derivado dos próprios dados JÁ AUDITADOS e serve
 * para detectar capítulo truncado (ex.: o leitor devolveu só parte do texto).
 * Regerar quando os dados mudarem de forma legítima:
 *   node scripts/verificar-dados.mjs --atualizar-gabarito
 */
async function carregarReferencia(caminho, catalogo) {
  if (!caminho || !existsSync(caminho)) return null;
  try {
    const dados = JSON.parse(readFileSync(caminho, 'utf8').replace(/^\uFEFF/, ''));
    const livros = dados.livros || {};
    const mapa = new Map();
    catalogo.forEach((meta) => {
      const capitulos = livros[String(meta.id)] || {};
      Object.entries(capitulos).forEach(([cap, quantidade]) => {
        mapa.set(`${meta.id}:${cap}`, Number(quantidade));
      });
    });
    return mapa.size ? mapa : null;
  } catch (erro) {
    console.warn(`   (aviso) gabarito ignorado: ${erro.message}`);
    return null;
  }
}

// ------------------------------------------------------------------- execução
// Só executa quando chamado direto (`node scripts/baixar-ccb-1948.mjs`); assim o
// módulo pode ser importado em testes sem disparar o download.
const executandoDireto =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (!executandoDireto) {
  // Importado como biblioteca: apenas exporta limparTexto/parsearCapitulo.
} else {
console.log('════════════════════════════════════════════════════════════');
console.log(' ARC 1948 (edição usada pela CCB) — leitor oficial');
console.log('════════════════════════════════════════════════════════════');
console.log(` Fonte   : ${SITE}/livro/<livro>/<capítulo>`);
console.log(` Saída   : ${saida}`);
console.log(` Ritmo   : ${delay} ms entre requisições${forcar ? ' · --forcar' : ''}\n`);

mkdirSync(saida, { recursive: true });

// Modo depuração: --pagina=gen/1
if (paginaDebug) {
  const [slug, cap] = paginaDebug.split('/');
  const versiculos = await buscarCapitulo(slug, Number(cap || 1));
  console.log(` ${slug} ${cap}: ${versiculos.length} versículos`);
  versiculos.slice(0, 4).forEach((v) => console.log(`   ${v.numero}. ${v.texto.slice(0, 96)}`));
  const pericopes = versiculos.filter((v) => v.titulo_subtitulo);
  console.log(` perícopes: ${pericopes.length}`);
  pericopes.slice(0, 3).forEach((v) => console.log(`   v${v.numero} → ${v.titulo_subtitulo.slice(0, 80)}`));
  process.exit(0);
}

const alvos = limite ? CATALOGO.slice(0, limite) : CATALOGO;
const t0 = Date.now();
let totalVersiculos = 0;
let totalPericopes = 0;
let capitulosBaixados = 0;
const problemas = [];
const pendentes = [];

// ---------------------------------------------------------------- modo --lacunas
// Preenche capítulos ausentes/vazios/curtos usando a edição de referência (2009)
// apenas como gabarito de CONTAGEM — o texto continua vindo do leitor da CCB.
if (args.lacunas) {
  const referencia = await carregarReferencia(
    args.referencia
      ? resolve(RAIZ, String(args.referencia))
      : join(RAIZ, 'data', 'gabarito-versoes.json'),
    CATALOGO,
  );
  console.log(
    referencia
      ? ` Gabarito: ${referencia.size} capítulos (para detectar capítulo truncado)\n`
      : ' Sem gabarito (só capítulos ausentes/vazios serão corrigidos)\n',
  );

  let preenchidos = 0;
  let falhas = 0;

  for (const meta of alvos) {
    const caminho = join(saida, `${meta.slug}.json`);
    if (!existsSync(caminho)) {
      console.log(`  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(20)} arquivo ausente — use o modo normal`);
      continue;
    }
    const dados = JSON.parse(readFileSync(caminho, 'utf8').replace(/^\uFEFF/, ''));
    dados.capitulos = dados.capitulos || {};
    const slug = SLUGS[CATALOGO.indexOf(meta)];
    let mudou = false;
    const pendencias = [];

    // Livro ainda com outra edição? Refaz TODOS os capítulos (o teto da
    // referência só ajuda a achar buracos; a versão é decidida pela fonte).
    const edicaoErrada = !String(dados.fonte || '').includes('ARC 1948');
    if (edicaoErrada) {
      console.log(`  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(20)} edição diferente ('${(dados.fonte || 'sem fonte').slice(0, 34)}') → refazendo`);
    }

    for (let cap = 1; cap <= Number(meta.total_capitulos); cap += 1) {
      const atual = dados.capitulos[String(cap)] || [];
      const esperado = referencia ? referencia.get(`${meta.id}:${cap}`) : null;
      if (!edicaoErrada && atual.length && (esperado == null || atual.length >= esperado)) continue;
      pendencias.push({ cap, atual: atual.length, esperado });
    }
    if (!pendencias.length) continue;

    console.log(`  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(20)} ${pendencias.length} capítulo(s) a corrigir: ${pendencias.map((p) => p.cap).join(', ')}`);
    for (const { cap, atual, esperado } of pendencias) {
      try {
        const versiculos = await buscarComBackoff(slug, cap);
        dados.capitulos[String(cap)] = versiculos;
        preenchidos += 1;
        mudou = true;
        console.log(`      + cap ${cap}: ${versiculos.length} versículos (tinha ${atual}, referência ${esperado ?? '—'})`);
      } catch (erro) {
        falhas += 1;
        console.log(`      ✖ cap ${cap}: ${erro.message.slice(0, 80)}`);
      }
      await dormir(delay);
    }

    if (mudou) {
      const ordenado = {};
      Object.keys(dados.capitulos)
        .map(Number)
        .sort((a, b) => a - b)
        .forEach((k) => {
          ordenado[String(k)] = dados.capitulos[String(k)];
        });
      dados.capitulos = ordenado;
      dados.fonte = 'ARC 1948 — edição usada pela CCB (leitor oficial bibliaccb.com.br)';
      dados.perifericos = {
        versiculos: Object.values(ordenado).reduce((s, v) => s + v.length, 0),
        capitulos: Object.keys(ordenado).length,
        pericopes: Object.values(ordenado).flat().filter((v) => v.titulo_subtitulo).length,
      };
      writeFileSync(caminho, `${JSON.stringify(dados)}\n`, 'utf8');
      console.log(`      ✔ arquivo atualizado (${dados.perifericos.capitulos} capítulos · ${dados.perifericos.versiculos} versículos)`);
    }
  }

  console.log('\n────────────────────────────────────────────────────────────');
  console.log(` Capítulos preenchidos : ${preenchidos}`);
  console.log(` Ainda com falha       : ${falhas}`);
  process.exit(falhas ? 1 : 0);
}

for (const [i, meta] of alvos.entries()) {
  const slug = SLUGS[CATALOGO.indexOf(meta)];
  const destino = join(saida, `${meta.slug}.json`);

  if (!forcar && existsSync(destino)) {
    const anterior = JSON.parse(readFileSync(destino, 'utf8').replace(/^\uFEFF/, ''));
    const caps = Object.keys(anterior.capitulos || {}).length;
    console.log(`  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(20)} pulado (${caps} capítulos já gravados)`);
    continue;
  }

  console.log(`  ${String(meta.id).padStart(2, '0')} ${meta.nome.padEnd(20)} baixando ${meta.total_capitulos} capítulos…`);
  const capitulos = {};
  let versiculosLivro = 0;
  let pericopesLivro = 0;

  for (let cap = 1; cap <= Number(meta.total_capitulos); cap += 1) {
    let versiculos = null;
    let ultimoErro = '';
    try {
      versiculos = await buscarComBackoff(slug, cap);
    } catch (erro) {
      ultimoErro = erro.message;
    }

    if (!versiculos) {
      problemas.push(`${meta.nome} ${cap}: ${ultimoErro}`);
      pendentes.push(`${slug}/${cap}`);
      continue;
    }

    capitulos[String(cap)] = versiculos;
    versiculosLivro += versiculos.length;
    pericopesLivro += versiculos.filter((v) => v.titulo_subtitulo).length;
    capitulosBaixados += 1;

    const feitos = cap;
    const pct = Math.round((feitos / Number(meta.total_capitulos)) * 100);
    const segundos = (Date.now() - t0) / 1000;
    const ritmo = capitulosBaixados / Math.max(0.001, segundos);
    const restantes = alvos.reduce((s, l) => s + Number(l.total_capitulos), 0) - capitulosBaixados;
    process.stdout.write(
      `\r      cap ${String(feitos).padStart(3)}/${meta.total_capitulos} (${pct}%) · ${versiculosLivro} vers. · ETA ~${Math.round(restantes / Math.max(0.001, ritmo))}s   `,
    );
    await dormir(delay);
  }
  process.stdout.write('\n');

  writeFileSync(
    destino,
    `${JSON.stringify({
      livro_id: meta.id,
      slug: meta.slug,
      nome: meta.nome,
      fonte: 'ARC 1948 — edição usada pela CCB (leitor oficial bibliaccb.com.br)',
      perifericos: { versiculos: versiculosLivro, capitulos: Object.keys(capitulos).length, pericopes: pericopesLivro },
      capitulos,
    })}\n`,
    'utf8',
  );

  totalVersiculos += versiculosLivro;
  totalPericopes += pericopesLivro;
  console.log(
    `      ✔ ${Object.keys(capitulos).length} capítulos · ${versiculosLivro} versículos · ${pericopesLivro} perícopes · ${(statSync(destino).size / 1024).toFixed(0)} KB`,
  );
}

console.log('\n────────────────────────────────────────────────────────────');
console.log(` Capítulos baixados : ${capitulosBaixados}`);
console.log(` Versículos         : ${totalVersiculos.toLocaleString('pt-BR')}`);
console.log(` Perícopes          : ${totalPericopes.toLocaleString('pt-BR')}`);
console.log(` Tempo              : ${((Date.now() - t0) / 1000 / 60).toFixed(1)} min`);
if (problemas.length) {
  console.log(`\n ⚠️  ${problemas.length} capítulo(s) com falha:`);
  problemas.slice(0, 8).forEach((p) => console.log(`    • ${p}`));
  console.log(`    Rode de novo para retomar: node scripts/baixar-ccb-1948.mjs`);
} else {
  console.log(' ✔ Nenhuma falha.');
}
console.log('\n Próximos passos:');
console.log('   npm run db:seed:completo   # envia a ARC 1948 para o Supabase');
console.log('   npm run build              # empacota em dist/');
}
