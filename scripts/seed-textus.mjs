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
const FONTE = 'Textus Receptus (Scrivener 1894) · tradução literal gerada para comparação';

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

  let literais = {};
  if (!soCarregar) {
    if (soGrego) {
      console.log('• modo --so-grego: pulando a tradução literal');
    } else if (!env.GROQ_API_KEY) {
      console.error('✖ Falta GROQ_API_KEY no ambiente (ou use --so-grego).');
      process.exit(1);
    } else {
      literais = await gerarLiterais(itens, env.GROQ_API_KEY);
    }
  } else if (existsSync(CHECKPOINT)) {
    literais = JSON.parse(readFileSync(CHECKPOINT, 'utf8'));
  }

  const linhas = [];
  let semMapa = 0;
  let semTraducao = 0;
  for (const v of itens) {
    const livro = ordemParaLivro.get(v.ordem);
    const id = porChave.get(`${livro}|${v.capitulo}|${v.versiculo}`);
    if (!id) {
      semMapa += 1;
      continue;
    }
    if (jaTem.has(id)) continue;
    const literal = literais[`${v.ordem}:${v.capitulo}:${v.versiculo}`] || '';
    if (!literal) {
      semTraducao += 1;
      continue; // sem tradução não há como comparar: não entra
    }
    const fortes = `{${v.strongs.join(',')}}`;
    const aspas = (t) => `"${String(t).replace(/"/g, '""')}"`;
    linhas.push([id, livro, v.capitulo, v.versiculo, '', aspas(v.transliteracao), aspas(literal), aspas(fortes), '', aspas(FONTE)].join(','));
  }

  console.log(`• para carregar: ${linhas.length}`);
  console.log(`  (fora do mapa: ${semMapa} · sem tradução: ${semTraducao})`);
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
// --------------------------------------------------------------------------- IA
// A traducao literal e o que permite COMPARAR: portugues x grego nao da numero.
// A entrada vem transliterada (byztxt usa letras latinas: h=η w=ω f=φ c=χ y=θ x=ξ q=ψ v=ν).
async function traduzirLote(chave, itens) {
  const linhas = itens.map((v) => v.ordem + ':' + v.capitulo + ':' + v.versiculo + '\t' + v.transliteracao).join('\n');
  const resposta = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + chave },
    body: JSON.stringify({
      model: 'openai/gpt-oss-20b',
      temperature: 0,
      max_tokens: 8000,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Voce traduz grego do Textus Receptus para o portugues de forma ESTRITAMENTE LITERAL, palavra por palavra, mantendo a ordem do original grego (mesmo que soe estranho). O texto de entrada vem TRANSLITERADO em letras latinas (h=η, w=ω, f=φ, c=χ, y=θ, x=ξ, q=ψ, v=ν final). Nao interprete, nao comente, nao coloque numeros de versiculo no texto. Responda SOMENTE um objeto JSON cujas chaves sao exatamente as referencias recebidas.',
        },
        { role: 'user', content: 'Traduza literalmente cada linha:\n' + linhas },
      ],
    }),
  });
  if (!resposta.ok) throw new Error('IA respondeu ' + resposta.status);
  const json = await resposta.json();
  const conteudo = (json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '{}';
  try {
    return JSON.parse(conteudo);
  } catch {
    return {};
  }
}

let espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function gerarLiterais(itens, chave) {
  const feitos = existsSync(CHECKPOINT) ? JSON.parse(readFileSync(CHECKPOINT, 'utf8')) : {};
  const ref = (v) => v.ordem + ':' + v.capitulo + ':' + v.versiculo;
  const faltam = itens.filter((v) => !feitos[ref(v)]);
  console.log('• traducao literal: ' + Object.keys(feitos).length + ' prontas · ' + faltam.length + ' faltando');
  const TAM = 40; // lotes maiores = menos requisições (o limite é por minuto)
  for (let i = 0; i < faltam.length; i += TAM) {
    const lote = faltam.slice(i, i + TAM);
    for (let tentativa = 1; tentativa <= 3; tentativa += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const resposta = await traduzirLote(chave, lote);
        for (const v of lote) {
          const texto = resposta[ref(v)];
          if (typeof texto === 'string' && texto.trim()) feitos[ref(v)] = texto.trim();
        }
        break;
      } catch (erro) {
        if (tentativa === 3) console.warn('  lote ' + i + ' falhou: ' + (erro && erro.message ? erro.message : erro));
        // eslint-disable-next-line no-await-in-loop
        else await espera(6000 * tentativa);
      }
    }
    if (i % (TAM * 5) === 0) {
      writeFileSync(CHECKPOINT, JSON.stringify(feitos), 'utf8');
      console.log('  ' + (i + lote.length) + '/' + faltam.length + ' · ' + Object.keys(feitos).length + ' prontas');
    }
    // eslint-disable-next-line no-await-in-loop
    await espera(20000); // limita por TOKENS/minuto da IA (cota gratuita)
  }
  writeFileSync(CHECKPOINT, JSON.stringify(feitos), 'utf8');
  return feitos;
}
