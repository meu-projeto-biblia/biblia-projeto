/**
 * ============================================================================
 *  seed-textus-portugues.mjs — a “leitura em português” do Textus Receptus
 *
 *  Por que existe: comparar a ARC com o grego/transliteração não gera número
 *  nenhum — a % de diferença precisa de um TEXTO PORTUGUÊS fiel ao TR.
 *  Gerar por IA foi testado e REPROVADO (alucinações), então usamos um texto
 *  humano: a **Almeida** (edição atualizada), que é uma leitura baseada no
 *  Textus Receptus — mesma família da ARC.
 *
 *  O que faz: lê `.cache/pt_aa.json`, mapeia por POSIÇÃO (66 livros em ordem),
 *  e preenche `traducao_literal` APENAS onde está vazio (as curadas ficam).
 *
 *  De onde vêm os arquivos (ficam em `.cache/`, que é ignorado pelo git):
 *    • .cache/pt_aa.json     → repo `pablosnascimento/biblia`, arquivo `json/pt_aa.json`
 *    • .cache/almeida-ltr.txt → repo `bible-hub/Bibles`, arquivo
 *      `Portuguese__Almeida_Atualizada__almeida__LTR.txt`
 *      (formato `40N||5||1||texto` — usado só para os versículos que faltam no
 *       JSON, hoje 1 João 4–5 + Mt 2:23, 27:66 e Lc 22:71)
 *
 *  ⚠️ Este texto é de uma edição com direitos autorais: uso PRIVADO neste app.
 *     Para trocar a fonte, basta apontar outra aqui e rodar de novo.
 *
 *  Uso: node scripts/seed-textus-portugues.mjs
 * ============================================================================
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rodar = promisify(execFile);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONTE_PT = path.join(RAIZ, '.cache', 'pt_aa.json');
const FONTE_TXT = path.join(RAIZ, '.cache', 'almeida-ltr.txt');
const CSV = path.join(RAIZ, '.cache', 'textus-portugues.csv');
const NOTA = 'Almeida (edição atualizada) — leitura baseada no Textus Receptus · comparação';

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
if (!existsSync(FONTE_PT)) {
  console.error(`✖ Falta ${FONTE_PT} (baixe o JSON da Almeida para .cache/).`);
  process.exit(1);
}

async function sql(comando, tentativas = 4) {
  for (let i = 1; i <= tentativas; i += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { stdout } = await rodar('psql', [url, '-X', '-q', '-A', '-t', '-F', '\t', '-c', comando], {
        maxBuffer: 96 * 1024 * 1024,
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

async function principal() {
  console.log('\n════════════════════════════════════════════════════════════');
  console.log(' Leitura em português do Textus Receptus (Almeida atualizada)');
  console.log('════════════════════════════════════════════════════════════\n');

  const dados = JSON.parse(readFileSync(FONTE_PT, 'utf8').replace(/^\uFEFF/, ''));
  const livros = Array.isArray(dados) ? dados : dados.books || [];
  console.log(`• livros no arquivo: ${livros.length}`);

  // NT = posições 40..66 (Mateus..Apocalipse) — mapeia por POSIÇÃO, sem nomes.
  const porChave = new Map();
  for (const linha of await sql('select id, livro_id, capitulo, versiculo from versiculos where livro_id >= 40')) {
    const [id, livro, capitulo, versiculo] = linha.split('\t');
    porChave.set(`${Number(livro)}|${Number(capitulo)}|${Number(versiculo)}`, Number(id));
  }
  console.log(`• versículos do NT no banco: ${porChave.size}`);

  const semTexto = new Set(
    (await sql("select versiculo_id from textus_receptus where coalesce(traducao_literal, '') = '' and versiculo_id is not null"))
      .map((l) => Number(l)),
  );
  console.log(`• sem texto português (só esses serão preenchidos): ${semTexto.size}`);

  const linhas = [];
  let fora = 0;
  for (let i = 39; i < livros.length; i += 1) {
    const livro = livros[i];
    const ordem = i + 1;
    const caps = livro?.chapters || [];
    for (let c = 1; c <= caps.length; c += 1) {
      const versos = caps[c - 1]?.[String(c)] || {};
      for (const [v, texto] of Object.entries(versos)) {
        const id = porChave.get(`${ordem}|${c}|${Number(v)}`);
        if (!id) {
          fora += 1;
          continue;
        }
        if (!semTexto.has(id)) continue; // curados ficam como estão
        const limpo = String(texto).replace(/\s+/g, ' ').trim();
        if (!limpo) continue;
        linhas.push(`${id},"${limpo.replace(/"/g, '""')}"`);
      }
    }
  }

  console.log(`• para carregar: ${linhas.length} (fora do mapa: ${fora})`);

  // O JSON da Almeida tem falhas conhecidas (ex.: 1 João cap. 4–5). Para esses,
  // completa do arquivo-texto da MESMA edição, no formato `40N||5||1||texto`.
  const incluidos = new Set(linhas.map((l) => Number(l.slice(0, l.indexOf(',')))));
  if (existsSync(FONTE_TXT)) {
    const porRef = new Map();
    for (const linha of readFileSync(FONTE_TXT, 'utf8').split('\n')) {
      const p = linha.split('||');
      if (p.length < 4) continue;
      const ordem = Number(String(p[0]).slice(0, 2));
      porRef.set(
        `${ordem}|${Number(p[1])}|${Number(p[2])}`,
        p.slice(3).join('||').replace(/\s+/g, ' ').trim(),
      );
    }
    let completados = 0;
    for (const [chave, id] of porChave) {
      if (incluidos.has(id) || !semTexto.has(id)) continue;
      const texto = porRef.get(chave);
      if (!texto) continue;
      linhas.push(`${id},"${texto.replace(/"/g, '""')}"`);
      completados += 1;
    }
    console.log(`• completados pelo arquivo-texto: ${completados}`);
  } else {
    console.log(`• (sem ${path.basename(FONTE_TXT)} — os versículos que faltam no JSON ficam vazios)`);
  }

  if (!linhas.length) {
    console.log('\n✔ nada a preencher.');
    return;
  }

  writeFileSync(CSV, `versiculo_id,texto\n${linhas.join('\n')}\n`, 'utf8');

  console.log('• atualizando o banco (só onde estava vazio)…');
  const script = path.join(RAIZ, '.cache', 'textus-portugues.sql');
  writeFileSync(
    script,
    [
      'drop table if exists _pt;',
      'create temp table _pt (versiculo_id bigint primary key, texto text);',
      `\\copy _pt from '${CSV}' with (format csv, header true);`,
      'update public.textus_receptus t set traducao_literal = p.texto,',
      `       fonte = t.fonte || ' · ' || '${NOTA.replace(/'/g, "''")}'`,
      '  from _pt p where p.versiculo_id = t.versiculo_id;',
      'drop table if exists _pt;',
      '',
    ].join('\n'),
    'utf8',
  );
  await rodar('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', script], {
    maxBuffer: 96 * 1024 * 1024,
  });

  const [total] = await sql("select count(*) from textus_receptus where coalesce(traducao_literal, '') <> ''");
  console.log(`\n✔ pronto: ${total} versículos agora com a leitura em português do TR.`);
}

principal().catch((erro) => {
  console.error(`\n✖ ${erro?.message || erro}`);
  process.exit(1);
});
