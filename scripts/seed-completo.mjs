/**
 * ============================================================================
 *  seed-completo.mjs — envia a Bíblia INTEIRA para o Supabase (upsert em lotes)
 *
 *  Lê os 66 arquivos de public/data/livros/*.json (gerados por
 *  scripts/importar-biblia.mjs) e faz upsert em `versiculos` livro por livro,
 *  em lotes de 500 registros — idempotente por (livro_id, capitulo, versiculo).
 *
 *  Uso:
 *    SUPABASE_URL=https://<ref>.supabase.co \
 *    SUPABASE_SECRET_KEY=sb_secret_... node scripts/seed-completo.mjs
 *
 *  Opções:
 *    --dry-run        valida e conta, sem enviar nada
 *    --limite=N       processa apenas os N primeiros livros
 *    --lote=N         tamanho do lote (padrão 500)
 *    --sem-livros     não reenvia o catálogo dos 66 livros
 *    --pasta=CAMINHO  origem dos JSONs (padrão public/data/livros)
 * ============================================================================
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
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

const pasta = resolve(RAIZ, String(args.pasta || join('public', 'data', 'livros')));
const lote = Math.max(50, Number(args.lote || 500));
const limite = Number(args.limite || 0);
const dryRun = Boolean(args['dry-run']);
const semLivros = Boolean(args['sem-livros']);

const { SUPABASE_URL: URL_BASE } = process.env;
const CHAVE = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_KEY || '';

if (!dryRun && (!URL_BASE || !CHAVE)) {
  console.error(`✖ Faltam credenciais.
  SUPABASE_URL         : ${URL_BASE ? 'ok' : 'AUSENTE'}
  SUPABASE_SECRET_KEY  : ${CHAVE ? 'ok' : 'AUSENTE'}

Exemplo:
  SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SECRET_KEY=sb_secret_... \\
    node scripts/seed-completo.mjs`);
  process.exit(0);
}

if (!existsSync(pasta)) {
  console.error(`✖ Pasta não encontrada: ${pasta}\n  Rode antes: node scripts/importar-biblia.mjs --entrada=/caminho/json`);
  process.exit(1);
}

const lerJson = (caminho) => JSON.parse(readFileSync(caminho, 'utf8').replace(/^\uFEFF/, ''));

/** Uma requisição PostgREST com upsert. */
async function upsert(tabela, linhas, onConflict) {
  const query = onConflict ? `?on_conflict=${onConflict}` : '';
  const res = await fetch(`${URL_BASE}/rest/v1/${tabela}${query}`, {
    method: 'POST',
    headers: {
      apikey: CHAVE,
      Authorization: `Bearer ${CHAVE}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(linhas),
  });
  if (!res.ok) {
    const texto = await res.text();
    throw new Error(`HTTP ${res.status} em ${tabela}: ${texto.slice(0, 300)}`);
  }
  return linhas.length;
}

const arquivos = readdirSync(pasta)
  .filter((f) => f.endsWith('.json') && f !== 'livros.json')
  .sort();

const livros = arquivos
  .map((arquivo) => lerJson(join(pasta, arquivo)))
  .filter((d) => d && d.livro_id)
  .sort((a, b) => a.livro_id - b.livro_id);

console.log('════════════════════════════════════════════════════════════');
console.log(' Projeto Bíblia — seed COMPLETO no Supabase');
console.log('════════════════════════════════════════════════════════════');
console.log(` Pasta  : ${pasta}`);
console.log(` Livros : ${livros.length} arquivos`);
console.log(` Lote   : ${lote} registros/requisição`);
console.log(` Modo   : ${dryRun ? 'DRY-RUN (nada é enviado)' : 'upsert real'}`);
console.log('');

// ------------------------------------------------------------------ execução
const totalAlvo = livros
  .slice(0, limite || livros.length)
  .reduce((soma, l) => soma + Object.values(l.capitulos || {}).reduce((s, v) => s + v.length, 0), 0);

console.log(` Versículos a processar: ${totalAlvo.toLocaleString('pt-BR')}\n`);

const t0 = Date.now();
let enviados = 0;
let livrosProcessados = 0;
const falhas = [];

// 1) Catálogo dos 66 livros (idempotente por id)
if (!semLivros) {
  const catalogo = lerJson(join(RAIZ, 'data', 'livros.json'));
  if (dryRun) {
    console.log(`  [dry-run] livros: ${catalogo.length} registros seriam enviados`);
  } else {
    try {
      await upsert('livros', catalogo, 'id');
      console.log(`  livros            ✔ ${catalogo.length} registros (catálogo dos 66)`);
    } catch (erro) {
      console.error(`  livros            ✖ ${erro.message}`);
      falhas.push('livros');
    }
  }
}

// 2) Versículos, livro por livro e em lotes
for (const registro of livros) {
  if (limite && livrosProcessados >= limite) break;

  const nome = registro.nome || registro.slug;
  const linhas = [];
  Object.entries(registro.capitulos || {}).forEach(([capitulo, versiculos]) => {
    versiculos.forEach((v) => {
      linhas.push({
        livro_id: registro.livro_id,
        capitulo: Number(capitulo),
        versiculo: Number(v.numero), // nome da coluna na diretriz
        texto: v.texto,
        titulo_subtitulo: v.titulo_subtitulo ?? null,
        paragrafo: Boolean(v.paragrafo),
      });
    });
  });

  if (dryRun) {
    console.log(
      `  ${String(registro.livro_id).padStart(2, '0')} ${nome.padEnd(22)} ${String(
        linhas.length,
      ).padStart(5)} versículos (dry-run)`,
    );
    enviados += linhas.length;
    livrosProcessados += 1;
    continue;
  }

  const inicioLivro = Date.now();
  try {
    for (let i = 0; i < linhas.length; i += lote) {
      const fatia = linhas.slice(i, i + lote);
      // eslint-disable-next-line no-await-in-loop
      await upsert('versiculos', fatia, 'livro_id,capitulo,versiculo');
      enviados += fatia.length;
    }
    const pct = Math.round((enviados / totalAlvo) * 100);
    const segundos = (Date.now() - t0) / 1000;
    const velocidade = enviados / Math.max(0.001, segundos);
    const restantes = (totalAlvo - enviados) / Math.max(0.001, velocidade);
    console.log(
      `  ${String(registro.livro_id).padStart(2, '0')} ${nome.padEnd(22)} ${String(
        linhas.length,
      ).padStart(5)} versículos ${String(Date.now() - inicioLivro).padStart(6)} ms   [${pct}% · ~${Math.round(
        restantes,
      )}s]`,
    );
  } catch (erro) {
    console.error(
      `  ${String(registro.livro_id).padStart(2, '0')} ${nome.padEnd(22)} ✖ ${erro.message.slice(0, 140)}`,
    );
    falhas.push(nome);
  }
  livrosProcessados += 1;
}

// ------------------------------------------------------------------- resumo
const segundosTotais = ((Date.now() - t0) / 1000).toFixed(1);
console.log('\n────────────────────────────────────────────────────────────');
console.log(` Livros processados : ${livrosProcessados}`);
console.log(` Versículos enviados: ${enviados.toLocaleString('pt-BR')}`);
console.log(` Tempo              : ${segundosTotais} s`);
console.log(falhas.length ? ` ⚠️  Falhas: ${falhas.join(', ')}` : ' ✔ Sem falhas.');

// 3) Conferência final contra o servidor (contagem real)
if (!dryRun) {
  try {
    const res = await fetch(`${URL_BASE}/rest/v1/versiculos?select=id`, {
      headers: {
        apikey: CHAVE,
        Authorization: `Bearer ${CHAVE}`,
        Prefer: 'count=exact',
        Range: '0-0',
      },
    });
    const total = (res.headers.get('content-range') || '').split('/')[1];
    if (total) console.log(`\n Conferência no Supabase: ${Number(total).toLocaleString('pt-BR')} versículos na tabela.`);
  } catch {
    /* contagem apenas informativa */
  }
}
