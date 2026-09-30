/**
 * ============================================================================
 *  seed-referencias.mjs — referências cruzadas (TSK / OpenBible.info, CC-BY)
 *
 *  A tabela `referencias` estava praticamente vazia e a consulta do app ainda
 *  usava o nome ANTIGO da coluna (`versiculo_id`, renomeada para
 *  `versiculo_origem_id`) — por isso a tela dizia “sem referências cadastradas”.
 *
 *  Este script:
 *    1. baixa a base pública de referências cruzadas (Treasury of Scripture
 *       Knowledge, a mesma que Bíblias de estudo usam);
 *    2. mapeia cada referência (OSIS, ex.: `Gen.1.1 → John.3.16`) para os
 *       versículos do NOSSO banco (livro_id, capítulo, número → id);
 *    3. gera um CSV e carrega a tabela `referencias` com `\copy`
 *       (versiculo_origem_id, tipo, rotulo, versiculo_destino_id, descricao, peso).
 *
 *  Idempotente: o que já existe (mesmo par origem→destino) é ignorado.
 *  Uso:  node scripts/seed-referencias.mjs
 * ============================================================================
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rodar = promisify(execFile);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONTE =
  'https://a.openbible.info/data/cross-references.zip';
const CACHE_ZIP = path.join(RAIZ, '.cache', 'cross-references.zip');
const CACHE_TXT = path.join(RAIZ, '.cache', 'cross_references.txt');
const SAIDA_CSV = path.join(RAIZ, '.cache', 'referencias.csv');

/** Ordem canônica dos 66 livros (códigos OSIS do arquivo do TSK). */
const OSIS = [
  'Gen', 'Exod', 'Lev', 'Num', 'Deut', 'Josh', 'Judg', 'Ruth', '1Sam', '2Sam',
  '1Kgs', '2Kgs', '1Chr', '2Chr', 'Ezra', 'Neh', 'Esth', 'Job', 'Ps', 'Prov',
  'Eccl', 'Song', 'Isa', 'Jer', 'Lam', 'Ezek', 'Dan', 'Hos', 'Joel', 'Amos',
  'Obad', 'Jonah', 'Mic', 'Nah', 'Hab', 'Zeph', 'Hag', 'Zech', 'Mal',
  'Matt', 'Mark', 'Luke', 'John', 'Acts', 'Rom', '1Cor', '2Cor', 'Gal', 'Eph',
  'Phil', 'Col', '1Thess', '2Thess', '1Tim', '2Tim', 'Titus', 'Phlm', 'Heb',
  'Jas', '1Pet', '2Pet', '1John', '2John', '3John', 'Jude', 'Rev',
];

function lerEnv(caminho) {
  if (!existsSync(caminho)) return {};
  const saida = {};
  for (const linha of readFileSync(caminho, 'utf8').split('\n')) {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith('#')) continue;
    const igual = limpa.indexOf('=');
    if (igual < 1) continue;
    const chave = limpa.slice(0, igual).trim();
    const valor = limpa.slice(igual + 1).trim().replace(/^["']|["']$/g, '');
    saida[chave] = valor;
  }
  return saida;
}

const env = {
  ...lerEnv(path.join(RAIZ, '.env')),
  ...lerEnv(path.join(RAIZ, '.env.local')),
  ...process.env,
};
const url = env.DATABASE_URL || env.SUPABASE_POOLER_URL || '';
if (!url) {
  console.error('✖ Sem credenciais: defina DATABASE_URL (ou SUPABASE_POOLER_URL).');
  process.exit(1);
}

/** Roda SQL no banco e devolve as linhas já separadas por tabulação. */
async function sql(comando) {
  const { stdout } = await rodar('psql', [url, '-X', '-q', '-A', '-t', '-F', '\t', '-c', comando], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout.split('\n').filter((l) => l.trim() !== '');
}

/** Quebra uma referência OSIS em partes (Gen.1.1 · Is.55.8-Isa.55.9 → início + fim). */
function refDe(osis) {
  const texto = String(osis || '').trim();
  const [comeco, fim] = texto.split('-');
  const partes = comeco.split('.');
  if (partes.length < 3) return null;
  const [livro, capitulo, numero] = partes;
  const ordem = OSIS.indexOf(livro) + 1; // 1..66 (igual a livros.ordem)
  if (!ordem) return null;
  // Intervalo só vira “8-9” quando termina no MESMO livro e capítulo
  // (“Is.55.8-Isa.55.9” é outro livro: aí fica só o início, sem texto torto).
  let ate = '';
  if (fim) {
    const p = fim.split('.');
    if (p.length >= 3 && p[0] === livro && p[1] === capitulo) ate = `-${p[2]}`;
  }
  return { ordem, capitulo: Number(capitulo), numero, rotulo: `${capitulo}:${numero}${ate}` };
}

/** Baixa (uma vez) e devolve o texto do arquivo público do TSK. */
async function arquivoDoTSK() {
  mkdirSync(path.dirname(CACHE_ZIP), { recursive: true });
  if (existsSync(CACHE_TXT)) return readFileSync(CACHE_TXT, 'utf8');
  if (!existsSync(CACHE_ZIP)) {
    console.log(`→ baixando ${FONTE}`);
    const resposta = await fetch(FONTE);
    if (!resposta.ok) throw new Error(`falha ao baixar a base (HTTP ${resposta.status})`);
    writeFileSync(CACHE_ZIP, Buffer.from(await resposta.arrayBuffer()));
  }
  const { stdout } = await rodar('unzip', ['-p', CACHE_ZIP, 'cross_references.txt'], {
    maxBuffer: 64 * 1024 * 1024,
  });
  writeFileSync(CACHE_TXT, stdout, 'utf8');
  return stdout;
}

async function principal() {
  console.log('\n════════════════════════════════════════════════════════════');
  console.log(' Referências cruzadas (TSK) → tabela public.referencias');
  console.log('════════════════════════════════════════════════════════════\n');

  // livros.ordem = a posição canônica (1..66) — é o que liga o código OSIS ao banco.
  const abreviacoes = new Map(); // id do livro → abreviação (ex.: 43 → “Jo”)
  const ordemParaLivro = new Map(); // ordem 1..66 → id do livro
  for (const linha of await sql('select id, abreviacao, ordem from livros order by ordem')) {
    const [id, abrev, ordem] = linha.split('\t');
    abreviacoes.set(Number(id), abrev);
    ordemParaLivro.set(Number(ordem), Number(id));
  }
  console.log(`• livros no banco: ${abreviacoes.size}`);
  if (abreviacoes.size !== 66) {
    console.warn('  (esperado 66 — confira os livros antes de continuar)');
  }

  console.log('• lendo versículos do banco…');
  const porChave = new Map(); // "livro|capítulo|versículo" → id
  for (const linha of await sql('select id, livro_id, capitulo, versiculo from versiculos')) {
    const [id, livro, capitulo, versiculo] = linha.split('\t');
    porChave.set(`${Number(livro)}|${Number(capitulo)}|${Number(versiculo)}`, Number(id));
  }
  console.log(`  ${porChave.size} versículos indexados`);

  console.log('• referências que já existem (para não duplicar)…');
  const existentes = new Set();
  for (const linha of await sql('select versiculo_origem_id, versiculo_destino_id from referencias')) {
    const [origem, destino] = linha.split('\t');
    existentes.add(`${origem}->${destino}`);
  }
  console.log(`  ${existentes.size} já cadastradas`);

  console.log('• preparando a base pública de referências cruzadas…');
  const bruto = await arquivoDoTSK();

  const linhas = [];
  let semMapa = 0;
  let duplicadas = 0;
  for (const linha of bruto.split('\n')) {
    const [deOsis, paraOsis, votos] = linha.split('\t');
    if (!deOsis || !paraOsis || deOsis === 'From Verse') continue;
    const de = refDe(deOsis);
    const para = refDe(paraOsis);
    const livroDe = de ? ordemParaLivro.get(de.ordem) : null;
    const livroPara = para ? ordemParaLivro.get(para.ordem) : null;
    if (!de || !para || !livroDe || !livroPara) {
      semMapa += 1;
      continue;
    }
    const idOrigem = porChave.get(`${livroDe}|${de.capitulo}|${de.numero}`);
    const idDestino = porChave.get(`${livroPara}|${para.capitulo}|${para.numero}`);
    if (!idOrigem || !idDestino) {
      semMapa += 1; // versificação diferente (títulos de salmos etc.): não arrisca
      continue;
    }
    if (existentes.has(`${idOrigem}->${idDestino}`)) {
      duplicadas += 1;
      continue;
    }
    const peso = Math.min(1000, Math.max(1, Number(votos) || 1)); // tabela aceita 0..1000
    const rotulo = `${abreviacoes.get(livroPara) || ''} ${para.rotulo}`.trim();
    // CSV: origem, tipo, rótulo, destino, descrição (vazia → NULL), peso
    linhas.push(`${idOrigem},cruzada,"${rotulo}",${idDestino},,${peso}`);
  }

  console.log(`• referências prontas: ${linhas.length}`);
  console.log(`  (fora do mapa: ${semMapa} · já existiam: ${duplicadas})`);
  if (!linhas.length) {
    console.log('\n✔ nada a inserir.');
    return;
  }

  writeFileSync(
    SAIDA_CSV,
    'versiculo_origem_id,tipo,rotulo,versiculo_destino_id,descricao,peso\n'
      + `${linhas.join('\n')}\n`,
    'utf8',
  );

  console.log('• carregando no banco (\\copy) — pode levar um ou dois minutos…');
  await rodar(
    'psql',
    [
      url, '-X', '-q', '-v', 'ON_ERROR_STOP=1',
      '-c',
      `\\copy public.referencias(versiculo_origem_id, tipo, rotulo, versiculo_destino_id, descricao, peso) from '${SAIDA_CSV}' with (format csv, header true, null '')`,
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );

  const [total] = await sql('select count(*) from referencias');
  const [comRef] = await sql('select count(distinct versiculo_origem_id) from referencias');
  console.log(`\n✔ pronto: ${total} referências no total · ${comRef} versículos com referência.`);
}

principal().catch((erro) => {
  console.error(`\n✖ ${erro?.message || erro}`);
  process.exit(1);
});

