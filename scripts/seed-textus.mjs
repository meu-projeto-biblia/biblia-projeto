/**
 * ============================================================================
 *  seed-textus.mjs — Textus Receptus em TODOS os versículos do NT
 *
 *  Fonte do grego/transliteração: byztxt/greektext-scrivener (Scrivener 1894,
 *  domínio público — “copy freely”), os 27 livros do NT em .cache/scrivener/.
 *
 *  A COLUNA QUE IMPORTA PARA A COMPARAÇÃO é `traducao_literal` (em português):
 *  comparar português com grego não dá número nenhum. Essa tradução é gerada
 *  LITERALMENTE (palavra por palavra) pelo modelo do app, em lotes, com
 *  checkpoint em .cache/textus-literal.json (dá para retomar de onde parou).
 *
 *  Uso:
 *    GROQ_API_KEY=... node scripts/seed-textus.mjs            (tudo)
 *    GROQ_API_KEY=... node scripts/seed-textus.mjs --so-grego (sem IA)
 *    node scripts/seed-textus.mjs --carregar                  (só o COPY no banco)
 * ============================================================================
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rodar = promisify(execFile);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASTA_UTR = path.join(RAIZ, '.cache', 'tr-parsed');
const CHECKPOINT = path.join(RAIZ, '.cache', 'textus-literal.json');
const CSV_SAIDA = path.join(RAIZ, '.cache', 'textus.csv');

/** Códigos do byztxt → posição canônica do livro (ordem = livros.ordem). */
const ORDEM = {
  MT: 40, MR: 41, LU: 42, JOH: 43, AC: 44, RO: 45, '1CO': 46, '2CO': 47,
  GA: 48, EPH: 49, PHP: 50, COL: 51, '1TH': 52, '2TH': 53, '1TI': 54,
  '2TI': 55, TIT: 56, PHM: 57, HEB: 58, JAS: 59, '1PE': 60, '2PE': 61,
  '1JO': 62, '2JO': 63, '3JO': 64, JUDE: 65, RE: 66,
};
const FONTE = 'Textus Receptus (Scrivener 1894) · transliterado com Strong (byztxt)';

const env = { ...process.env };
for (const arquivo of ['.env', '.env.local']) {
  const caminho = path.join(RAIZ, arquivo);
  if (!existsSync(caminho)) continue;
  for (const linha of readFileSync(caminho, 'utf8').split('\n')) {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith('#')) continue;
    const igual = limpa.indexOf('=');
    if (igual < 1) continue;
    env[limpa.slice(0, igual).trim()] = limpa.slice(igual + 1).trim().replace(/^["']|["']$/g, '');
  }
}
const url = env.DATABASE_URL || env.SUPABASE_POOLER_URL || '';
if (!url) {
  console.error('✖ Sem credenciais: defina DATABASE_URL (ou SUPABASE_POOLER_URL).');
  process.exit(1);
}

async function sql(comando, tentativas = 4) {
  for (let i = 1; i <= tentativas; i += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { stdout } = await rodar('psql', [url, '-X', '-q', '-A', '-t', '-F', '\t', '-c', comando], {
        maxBuffer: 64 * 1024 * 1024,
      });
      return stdout.split('\n').filter((l) => l.trim() !== '');
    } catch (erro) {
      if (i === tentativas) throw erro;
      console.log(`  (banco oscilou — tentando de novo em ${3 * i}s)`);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
  return [];
}

/** Lê os 27 arquivos `.UTR` (palavra + Strong + {morfologia}) do TR. */
function lerTextus() {
  const dados = [];
  for (const arquivo of readdirSync(PASTA_UTR).filter((f) => f.endsWith('.UTR'))) {
    const ordem = ORDEM[arquivo.replace('.UTR', '')];
    if (!ordem) continue;
    const texto = readFileSync(path.join(PASTA_UTR, arquivo), 'utf8').replace(/\r/g, '');
    let atual = null;
    for (const linha of texto.split('\n')) {
      const m = linha.match(/^(\d+):(\d+)\s+(.*)$/);
      if (m) {
        atual = { ordem, capitulo: Number(m[1]), versiculo: Number(m[2]), palavras: [] };
        dados.push(atual);
        atual.palavras.push(...m[3].trim().split(/\s+/));
      } else if (atual && linha.trim()) {
        atual.palavras.push(...linha.trim().split(/\s+/));
      }
    }
  }
  return dados.map((v) => {
    const uteis = v.palavras.filter((p) => !p.startsWith('{'));
    // Convenção Robinson: Strong ≤ 5627; os números maiores são tempo/verbo/modo.
    const strongs = uteis.filter((p) => /^\d+$/.test(p) && Number(p) <= 5628);
    return {
      ordem: v.ordem,
      capitulo: v.capitulo,
      versiculo: v.versiculo,
      transliteracao: uteis.filter((p) => !/^\d+$/.test(p)).join(' '),
      strongs: [...new Set(strongs)].map((s) => `G${s}`),
    };
  });
}

async function principal() {
  const bandeiras = new Set(process.argv.slice(2));
  const soGrego = bandeiras.has('--so-grego');
  const soCarregar = bandeiras.has('--carregar');

  console.log('\n════════════════════════════════════════════════════════════');
  console.log(' Textus Receptus em todos os versículos do NT');
  console.log('════════════════════════════════════════════════════════════\n');

  const itens = lerTextus();
  console.log(`• versículos lidos do TR: ${itens.length}`);
  if (itens.length < 7000) {
    console.error('✖ Poucos versículos — confira .cache/tr-parsed/ antes de continuar.');
    process.exit(1);
  }

  // ordem (1..66) → id do livro; (livro|capítulo|versículo) → id do versículo
  const ordemParaLivro = new Map();
  for (const linha of await sql('select id, ordem from livros order by ordem')) {
    const [id, ordem] = linha.split('\t');
    ordemParaLivro.set(Number(ordem), Number(id));
  }
  const porChave = new Map();
  for (const linha of await sql('select id, livro_id, capitulo, versiculo from versiculos where livro_id >= 40')) {
    const [id, livro, capitulo, versiculo] = linha.split('\t');
    porChave.set(`${Number(livro)}|${Number(capitulo)}|${Number(versiculo)}`, Number(id));
  }
  console.log(`• mapa do NT: ${porChave.size} versículos no banco`);

  const jaTem = new Set();
  for (const linha of await sql('select versiculo_id from textus_receptus where versiculo_id is not null')) {
    jaTem.add(Number(linha));
  }
  console.log(`• já cadastrados no Textus: ${jaTem.size} (serão mantidos como estão)`);

  // Sem texto português fiel ao TR: as linhas entram com transliteração + Strong
  // (a “Diferença do Textus” aparece só nos versículos que já têm esse texto).

  const linhas = [];
  let semMapa = 0;
  for (const v of itens) {
    const livro = ordemParaLivro.get(v.ordem);
    const id = porChave.get(`${livro}|${v.capitulo}|${v.versiculo}`);
    if (!id) {
      semMapa += 1;
      continue;
    }
    if (jaTem.has(id)) continue;
    const fortes = `{${v.strongs.join(',')}}`;
    const aspas = (t) => `"${String(t).replace(/"/g, '""')}"`;
    // colunas: versiculo_id, livro_id, capitulo, versiculo, texto_grego (vazio),
    //          transliteracao, traducao_literal (vazio por enquanto), strong_codes, variante, fonte
    linhas.push([
      id, livro, v.capitulo, v.versiculo, '',
      aspas(v.transliteracao), '', aspas(fortes), '', aspas(FONTE),
    ].join(','));
  }

  console.log(`• para carregar: ${linhas.length}`);
  console.log(`  (fora do mapa: ${semMapa})`);

  if (!linhas.length) {
    console.log('\n✔ nada a carregar por enquanto.');
    return;
  }

  writeFileSync(
    CSV_SAIDA,
    'versiculo_id,livro_id,capitulo,versiculo,texto_grego,transliteracao,traducao_literal,strong_codes,variante,fonte\n'
      + `${linhas.join('\n')}\n`,
    'utf8',
  );

  console.log('• carregando no banco (\\copy) — pode levar alguns minutos…');
  await rodar(
    'psql',
    [
      url, '-X', '-q', '-v', 'ON_ERROR_STOP=1',
      '-c',
      `\\copy public.textus_receptus(versiculo_id, livro_id, capitulo, versiculo, texto_grego, transliteracao, traducao_literal, strong_codes, variante, fonte) from '${CSV_SAIDA}' with (format csv, header true, null '')`,
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );

  const [total] = await sql('select count(*) from textus_receptus');
  console.log(`\n✔ pronto: ${total} versículos com Textus no banco.`);
}

principal().catch((erro) => {
  console.error(`\n✖ ${erro?.message || erro}`);
  process.exit(1);
});
// ---------------------------------------------------------------------------
// NOTA (importante): as colunas `texto_grego` e `traducao_literal` ficam VAZIAS
// aqui de propósito.
//   • `texto_grego`: a base pública do byztxt é TRANSLITERADA (letras latinas).
//     Converter para grego "no escuro" poderia grafar errado o texto sagrado —
//     melhor deixar vazio e mostrar a transliteração (que é o dado real).
//   • `traducao_literal`: gerar por IA foi TESTADO e REPROVADO (alucinações:
//     “κλητός” saiu como “filho de Cleto”). A comparação “% de diferença com o
//     Textus” só entra quando existir um texto português fiel ao TR — de fonte
//     humana e confiável. Até lá o app mostra transliteração + Strong, e a
//     linha “Diferença do Textus Receptus” simplesmente não aparece.
// ---------------------------------------------------------------------------

