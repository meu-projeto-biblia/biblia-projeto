/**
 * ============================================================================
 *  seed-textus-hebraico.mjs — ORIGINAL do Antigo Testamento (hebraico)
 *
 *  POR QUE EXISTE: no Novo Testamento o app mostra o original grego (Textus
 *  Receptus) com transliteração e Strong. No ANTIGO Testamento não havia nada —
 *  o bloco só dizia “o Textus cobre só o Novo Testamento”. Aqui o original
 *  hebraico entra na MESMA tabela (`textus_receptus`), então o app já o busca
 *  pelo mesmo caminho (`rpc_textus`) — zero mudança de banco/RPC.
 *
 *  FONTE: STEPBible “TAHOT” (Translators Amalgamated Hebrew OT), baseado no
 *  Códice de Leningrado (WLC 4.20), com transliteração e Strong por palavra.
 *  Licença CC BY 4.0 — a atribuição vai no campo `fonte` e aparece na tela.
 *
 *  O que é gravado por versículo:
 *    texto_grego      → o texto HEBRAICO (com vogais e acentos)
 *    transliteracao   → transliteração do verso
 *    strong_codes     → códigos H#### (só Strong “de verdade”: 1..8674)
 *    traducao_literal → vazio de propósito: não há leitura em PORTUGUÊS fiel ao
 *                       hebraico aqui, e gerar por IA já foi reprovado no
 *                       projeto (alucinava). A comparação “% em comum” só faz
 *                       sentido entre dois textos em português.
 *
 *  Uso:
 *    node scripts/seed-textus-hebraico.mjs                 (baixa, converte, grava)
 *    node scripts/seed-textus-hebraico.mjs --so-converter  (usa o .cache)
 *    node scripts/seed-textus-hebraico.mjs --autoteste     (testa o parser)
 * ============================================================================
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rodar = promisify(execFile);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASTA = path.join(RAIZ, '.cache', 'tahot');
const CSV = path.join(RAIZ, '.cache', 'hebraico.csv');
const FONTE = 'Hebraico: Códice de Leningrado (WLC 4.20 · STEPBible TAHOT, CC BY 4.0)';

/** Códigos do STEPBible → posição canônica do livro (1..39 = Antigo Testamento). */
const LIVROS = {
  Gen: 1, Exo: 2, Lev: 3, Num: 4, Deu: 5, Jos: 6, Jdg: 7, Rut: 8,
  '1Sa': 9, '2Sa': 10, '1Ki': 11, '2Ki': 12, '1Ch': 13, '2Ch': 14,
  Ezr: 15, Neh: 16, Est: 17, Job: 18, Psa: 19, Pro: 20, Ecc: 21, Sng: 22,
  Isa: 23, Jer: 24, Lam: 25, Ezk: 26, Dan: 27, Hos: 28, Jol: 29, Amo: 30,
  Oba: 31, Jon: 32, Mic: 33, Nah: 34, Hab: 35, Zep: 36, Hag: 37, Zec: 38, Mal: 39,
};

const ARQUIVOS = [
  ['TAHOT%20Gen-Deu%20-%20Translators%20Amalgamated%20Hebrew%20OT%20-%20STEPBible.org%20CC%20BY.txt', 'gendeu.txt'],
  ['TAHOT%20Jos-Est%20-%20Translators%20Amalgamated%20Hebrew%20OT%20-%20STEPBible.org%20CC%20BY.txt', 'josest.txt'],
  ['TAHOT%20Job-Sng%20-%20Translators%20Amalgamated%20Hebrew%20OT%20-%20STEPBible.org%20CC%20BY.txt', 'jobsng.txt'],
  ['TAHOT%20Isa-Mal%20-%20Translators%20Amalgamated%20Hebrew%20OT%20-%20STEPBible.org%20CC%20BY.txt', 'isamal.txt'],
];
const BASE = 'https://raw.githubusercontent.com/STEPBible/STEPBible-Data/master/Translators%20Amalgamated%20OT%2BNT';

/** Só letras hebraicas (para descartar linhas que são só pontuação/markup). */
const temLetraHebraica = (texto) => /[\u05D0-\u05EA]/.test(texto || '');

/**
 * Limpa o hebraico do TAHOT para exibição:
 *   • “/” separa prefixo/raiz e “\” separa pontuação — fora da exibição;
 *   • maqqef (־) e sof pasuq (׃) FICAM (são pontuação do próprio texto).
 */
function limparHebraico(bruto) {
  return String(bruto || '').replace(/[\\/]/g, '').trim();
}

/**
 * Limpa a transliteração: tira os separadores de prefixo e o hífen de maqqef,
 * mantendo os pontos que marcam as sílabas (ajudam a ler em voz alta).
 */
function limparTransliteracao(bruto) {
  return String(bruto || '').replace(/[\\/]/g, '').replace(/-$/, '').trim();
}

/**
 * Strong de verdade: H1..H8674 (os H9xxx do TAHOT são etiquetas de afixos, não
 * números de Strong). Aceita o formato do TAHOT: `H9003/{H0776G}\H9014`.
 */
function extrairStrong(bruto) {
  const achados = String(bruto || '').match(/H0*(\d{1,4})[A-Za-z]?/g) || [];
  const numeros = achados
    .map((codigo) => Number(String(codigo).replace(/^H0*/, '').replace(/[A-Za-z]$/, '')))
    .filter((numero) => numero >= 1 && numero <= 8674);
  return [...new Set(numeros)].map((numero) => `H${numero}`);
}

/**
 * Interpreta UMA linha de dados do TAHOT.
 * @returns {{livro:number, capitulo:number, versiculo:number, ordem:number,
 *            hebraico:string, transliteracao:string, strongs:string[]}|null}
 */
export function interpretarLinha(linha) {
  if (!linha || linha.startsWith('#') || linha.startsWith(' ')) return null;
  const colunas = linha.split('\t');
  if (colunas.length < 5) return null;
  const [ref, hebraicoBruto, translitBruto, , strongBruto] = colunas;

  // `Job.1.1#03=L` → Job 1 1, palavra 3, tipo de texto “L” (Leningrado).
  const casamento = /^([1-3]?[A-Za-z]{3})\.(\d+)\.(\d+)#(\d+)(?:=([A-Za-z(].*))?$/.exec(ref.trim());
  if (!casamento) return null;
  const [, codigoLivro, capitulo, versiculo, ordem, tipo] = casamento;
  const livro = LIVROS[codigoLivro];
  if (!livro) return null;
  // Só o texto de Leningrado (as variantes Qere/Ketiv vêm em linhas próprias).
  if (tipo && tipo !== 'L') return null;

  const hebraico = limparHebraico(hebraicoBruto);
  if (!temLetraHebraica(hebraico)) return null; // só pontuação/maqef

  return {
    livro,
    capitulo: Number(capitulo),
    versiculo: Number(versiculo),
    ordem: Number(ordem),
    hebraico,
    transliteracao: limparTransliteracao(translitBruto),
    strongs: extrairStrong(strongBruto),
  };
}

/** Junta as palavras (já em ordem) num versículo. */
export function montarVersiculo(palavras) {
  const ordenadas = [...palavras].sort((a, b) => a.ordem - b.ordem);
  return {
    livro: ordenadas[0].livro,
    capitulo: ordenadas[0].capitulo,
    versiculo: ordenadas[0].versiculo,
    hebraico: ordenadas.map((p) => p.hebraico).join(' '),
    transliteracao: ordenadas.map((p) => p.transliteracao).filter(Boolean).join(' '),
    strongs: [...new Set(ordenadas.flatMap((p) => p.strongs))],
  };
}

/** Lê um arquivo do TAHOT e devolve os versículos montados. */
export function converterArquivo(caminho) {
  const conteudo = readFileSync(caminho, 'utf8');
  const porVersiculo = new Map();
  for (const linha of conteudo.split('\n')) {
    const palavra = interpretarLinha(linha);
    if (!palavra) continue;
    const chave = `${palavra.livro}|${palavra.capitulo}|${palavra.versiculo}`;
    if (!porVersiculo.has(chave)) porVersiculo.set(chave, []);
    porVersiculo.get(chave).push(palavra);
  }
  return [...porVersiculo.values()].map(montarVersiculo);
}

// ------------------------------------------------------------------ autoteste
function autoteste() {
  let ok = 0;
  let falhas = 0;
  const verificar = (nome, condicao) => {
    if (condicao) ok += 1;
    else falhas += 1;
    console.log(`  ${condicao ? 'OK  ' : 'FALHA'} ${nome}`);
  };
  const linhas = [
    ['Job.1.1#01=L\tאִישׁ\tish\ta man\t{H0376G}\tHNcmsa', 18, 1],
    ['Gen.1.1#03=L\tבְאֶרֶץ\tve.e.retz-\tin/ land of\tH9003/{H0776G}\\H9014\tHR/Ncfsc', 1, 3],
    ['# Job.1.1\tish (אִישׁ)\tha.Yah (הָיָה)', null, null],
    ['Job.1.1#01=Q(K)\tאִישׁ\tish\ta man\t{H0376G}\tHNcmsa', null, null],
    ['Gen.1.1#07=L\t\\-\t-\t\tH9014\tHTo', null, null],
  ];
  for (const [linha, livro, ordem] of linhas) {
    const r = interpretarLinha(linha);
    const passou = livro === null ? r === null : Boolean(r && r.livro === livro && r.ordem === ordem);
    verificar(`linha: ${linha.slice(0, 40)}`, passou);
  }
  const v = montarVersiculo([
    { livro: 1, capitulo: 1, versiculo: 1, ordem: 2, hebraico: 'בָּרָא', transliteracao: 'ba.ra', strongs: ['H1254'] },
    { livro: 1, capitulo: 1, versiculo: 1, ordem: 1, hebraico: 'בְּרֵאשִׁית', transliteracao: 'be.re.shit', strongs: ['H7225'] },
  ]);
  verificar('montar versículo (ordem + junção)',
    v.hebraico.startsWith('בְּרֵאשִׁית') && v.transliteracao === 'be.re.shit ba.ra' && v.strongs.length === 2);
  const st = extrairStrong('H9003/{H0776G}\\H9014').join(',');
  verificar(`Strong só “de verdade” (${st})`, st === 'H776');
  console.log(`\n════════ ${ok} OK · ${falhas} falhas ════════`);
  process.exit(falhas ? 1 : 0);
}

// ---------------------------------------------------------------------- main
async function baixar() {
  mkdirSync(PASTA, { recursive: true });
  for (const [remoto, local] of ARQUIVOS) {
    const destino = path.join(PASTA, local);
    if (existsSync(destino) && readFileSync(destino, 'utf8').length > 1000) {
      console.log(`  ok   ${local} (já baixado)`);
      continue;
    }
    console.log(`  baixando ${local} …`);
    await rodar('curl', ['-sSfL', '-o', destino, `${BASE}/${remoto}`], { maxBuffer: 8 * 1024 * 1024 });
  }
}

function carregarEnv() {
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
  return env;
}

async function principal() {
  const argumentos = process.argv.slice(2);
  if (argumentos.includes('--autoteste')) {
    autoteste();
    return;
  }
  if (!argumentos.includes('--so-converter')) await baixar();

  console.log('• convertendo (pode levar 1-2 minutos)…');
  const versiculos = [];
  for (const [, local] of ARQUIVOS) {
    const caminho = path.join(PASTA, local);
    if (!existsSync(caminho)) continue;
    const doArquivo = converterArquivo(caminho);
    console.log(`  ${local}: ${doArquivo.length} versículos`);
    versiculos.push(...doArquivo);
  }
  console.log(`• total: ${versiculos.length} versículos do Antigo Testamento`);

  const aspas = (t) => `"${String(t).replace(/"/g, '""')}"`;
  const linhas = versiculos.map((v) => [
    v.livro, v.capitulo, v.versiculo,
    aspas(v.hebraico), aspas(v.transliteracao), aspas(`{${v.strongs.join(',')}}`), aspas(FONTE),
  ].join(','));
  writeFileSync(
    CSV,
    'livro_id,capitulo,versiculo,texto_grego,transliteracao,strong_codes,fonte\n' + linhas.join('\n') + '\n',
    'utf8',
  );
  console.log(`• CSV: ${CSV}`);

  const env = carregarEnv();
  const url = env.DATABASE_URL;
  if (!url) {
    console.log('\n sem DATABASE_URL (.env/.env.local) — CSV gerado, nada foi gravado no banco.');
    return;
  }

  console.log('• gravando no banco (staging + upsert por posição)…');
  const sql = [
    'create temp table _hebraico (livro_id smallint, capitulo smallint, versiculo smallint, texto_grego text, transliteracao text, strong_codes text[], fonte text);',
    `\\copy _hebraico(livro_id,capitulo,versiculo,texto_grego,transliteracao,strong_codes,fonte) from '${CSV}' with (format csv, header true)`,
    'insert into public.textus_receptus (versiculo_id, livro_id, capitulo, versiculo, texto_grego, transliteracao, strong_codes, fonte)',
    'select v.id, h.livro_id, h.capitulo, h.versiculo, h.texto_grego, h.transliteracao, h.strong_codes, h.fonte',
    '  from _hebraico h',
    '  join public.versiculos v on v.livro_id = h.livro_id and v.capitulo = h.capitulo and v.versiculo = h.versiculo',
    'on conflict (livro_id, capitulo, versiculo) do update',
    '  set texto_grego = excluded.texto_grego, transliteracao = excluded.transliteracao,',
    '      strong_codes = excluded.strong_codes, fonte = excluded.fonte;',
  ].join('\n');
  await rodar('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], { maxBuffer: 64 * 1024 * 1024 });

  const { stdout } = await rodar('psql', [url, '-X', '-q', '-A', '-t', '-c',
    'select count(*) filter (where livro_id <= 39), count(*) filter (where livro_id >= 40) from public.textus_receptus']);
  console.log(`\n=== pronto: Antigo Testamento ${stdout.trim().replace('|', ' · Novo Testamento ')} versículos ===`);
  console.log('  (confira no app: Similaridade num versículo do Antigo Testamento.)');
}

principal().catch((erro) => {
  console.error(`\n erro: ${erro?.message || erro}`);
  process.exit(1);
});
