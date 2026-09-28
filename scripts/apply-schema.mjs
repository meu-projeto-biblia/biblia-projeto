/**
 * ============================================================================
 *  apply-schema.mjs — aplica schema.sql no Supabase remoto (npm run db:apply)
 *
 *  Modos suportados (em ordem de preferência):
 *    1. SUPABASE_ACCESS_TOKEN (PAT `sbp_...`) + SUPABASE_PROJECT_REF
 *       → POST https://api.supabase.com/v1/projects/<ref>/database/query
 *    2. DATABASE_URL (postgres://...) — usa o cliente `psql`, se instalado
 *    3. MENSAGEM DE AJUDA, se nenhum dos dois existir
 *
 *  ⚠️ IMPORTANTE (diagnóstico já verificado neste projeto): a chave
 *  `sb_secret_...` fornecida é uma PROJECT SECRET KEY. Ela serve para a API
 *  REST/PostgREST do projeto, mas NÃO aplica DDL — o Management API exige um
 *  Personal Access Token (`sbp_...`). Por isso o script explica exatamente o
 *  que falta quando só a secret key estiver disponível.
 *
 *  Uso:
 *    node scripts/apply-schema.mjs                       # aplica schema.sql
 *    node scripts/apply-schema.mjs --dry-run             # só valida/exibe
 *    node scripts/apply-schema.mjs --arquivo=outro.sql
 *    SUPABASE_ACCESS_TOKEN=sbp_xxx SUPABASE_PROJECT_REF=abcdefghijklmnop \
 *      node scripts/apply-schema.mjs
 * ============================================================================
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const executar = promisify(execFile);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ------------------------------------------------------------- .env (simples)
function lerEnv(caminho) {
  if (!existsSync(caminho)) return {};
  const saida = {};
  for (const linha of readFileSync(caminho, 'utf8').split('\n')) {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith('#')) continue;
    const igual = limpa.indexOf('=');
    if (igual < 1) continue;
    const chave = limpa.slice(0, igual).trim();
    let valor = limpa.slice(igual + 1).trim();
    if ((valor.startsWith('"') && valor.endsWith('"')) || (valor.startsWith("'") && valor.endsWith("'"))) {
      valor = valor.slice(1, -1);
    }
    saida[chave] = valor;
  }
  return saida;
}

const env = {
  ...lerEnv(path.join(RAIZ, '.env.example')),
  ...lerEnv(path.join(RAIZ, '.env')),
  ...lerEnv(path.join(RAIZ, '.env.local')),
  ...process.env,
};

// ------------------------------------------------------------------ argumentos
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);

const arquivoSql = path.resolve(RAIZ, String(args.arquivo || 'schema.sql'));
const dryRun = Boolean(args['dry-run']);

if (!existsSync(arquivoSql)) {
  console.error(`✖ Arquivo SQL não encontrado: ${arquivoSql}`);
  process.exit(1);
}

const sql = readFileSync(arquivoSql, 'utf8');
const instrucoes = (sql.match(/;\s*$/gm) || []).length;

console.log('════════════════════════════════════════════════════════════');
console.log(' Projeto Bíblia — aplicar schema no Supabase');
console.log('════════════════════════════════════════════════════════════');
console.log(` Arquivo : ${path.relative(RAIZ, arquivoSql)}`);
console.log(` Tamanho : ${(sql.length / 1024).toFixed(1)} KB · ~${instrucoes} comandos`);
console.log(` Modo    : ${dryRun ? 'DRY-RUN (não envia nada)' : 'aplicação real'}`);
console.log('');

const tokenPat = env.SUPABASE_ACCESS_TOKEN || '';
const ref = env.SUPABASE_PROJECT_REF || '';
const databaseUrl = env.DATABASE_URL || '';
const secretKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '';

// ------------------------------------------------------------------ dry-run
if (dryRun) {
  const tabelas = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((m) => m[1]);
  const funcoes = [...sql.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]);
  const policies = [...sql.matchAll(/create policy (\w+)/g)].map((m) => m[1]);
  console.log('Tabelas detectadas :', tabelas.join(', ') || '(nenhuma)');
  console.log('Funções/RPC        :', funcoes.join(', ') || '(nenhuma)');
  console.log('Policies RLS       :', policies.join(', ') || '(nenhuma)');
  console.log('\nCredenciais disponíveis:');
  console.log(`  SUPABASE_ACCESS_TOKEN (sbp_) : ${tokenPat ? 'presente' : 'AUSENTE'}`);
  console.log(`  SUPABASE_PROJECT_REF         : ${ref || 'AUSENTE'}`);
  console.log(`  DATABASE_URL                 : ${databaseUrl ? 'presente' : 'AUSENTE'}`);
  console.log(`  SUPABASE_SECRET_KEY          : ${secretKey ? 'presente (não aplica DDL)' : 'AUSENTE'}`);
  console.log('\n✔ Dry-run concluído (nada foi enviado).');
  process.exit(0);
}

// ------------------------------------------- modo 1: Management API (PAT sbp_)
async function aplicarViaManagementApi() {
  const url = `https://api.supabase.com/v1/projects/${ref}/database/query`;
  console.log(`→ Enviando ${(sql.length / 1024).toFixed(1)} KB para ${url}`);
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 180000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenPat}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: sql }),
      signal: controlador.signal,
    });
    const texto = await res.text();
    if (!res.ok) {
      console.error(`✖ Management API respondeu HTTP ${res.status}`);
      console.error(texto.slice(0, 800));
      if (res.status !== 401 && res.status !== 403) {
        console.error(
          '\n💡 Dica: divida o schema.sql em partes (tabelas → funções → RLS) e rode novamente.',
        );
      }
      process.exit(1);
    }
    console.log('✔ Schema aplicado com sucesso no projeto', ref);
    if (texto && texto !== '[]') console.log('Resposta:', texto.slice(0, 400));
    return true;
  } catch (erro) {
    console.error('✖ Falha na chamada:', erro?.message || erro);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------- modo 2: Postgres direto
async function aplicarViaPsql() {
  try {
    console.log('→ Executando psql "$DATABASE_URL" -f schema.sql');
    const { stdout, stderr } = await executar(
      'psql',
      [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', arquivoSql],
      { maxBuffer: 12 * 1024 * 1024 },
    );
    if (stdout) console.log(stdout.trim().split('\n').slice(-12).join('\n'));
    if (stderr) console.warn(stderr.trim().split('\n').slice(-12).join('\n'));
    console.log('✔ Schema aplicado via psql.');
    return true;
  } catch (erro) {
    if (erro.code === 'ENOENT') {
      console.error('✖ Cliente `psql` não está instalado neste dispositivo.');
      console.error('  Termux:  pkg install postgresql');
      return false;
    }
    console.error('✖ psql falhou:', String(erro.stderr || erro.message).slice(0, 800));
    return false;
  }
}

// ---------------------------------------------------------------- diagnóstico
function ajuda() {
  console.log('✖ Não há credencial capaz de aplicar DDL neste ambiente.\n');
  console.log('Estado encontrado:');
  console.log(`  • SUPABASE_ACCESS_TOKEN (PAT sbp_...) : ${tokenPat ? 'presente' : 'AUSENTE'}`);
  console.log(`  • SUPABASE_PROJECT_REF                : ${ref || 'AUSENTE'}`);
  console.log(`  • DATABASE_URL                        : ${databaseUrl ? 'presente' : 'AUSENTE'}`);
  if (secretKey) {
    console.log(
      `  • SUPABASE_SECRET_KEY                 : presente (${secretKey.slice(0, 10)}…) — é uma` +
        ' PROJECT SECRET KEY',
    );
  }
  console.log(`
────────────────────────────────────────────────────────────────
POR QUE A SECRET KEY NÃO BASTA
A chave sb_secret_... autentica apenas a API REST/PostgREST do projeto
(inclui RPC e PostgREST), e NÃO o endpoint /database/query do Management
API — esse exige um Personal Access Token (sbp_...). Sem o ref do
projeto, nem a REST pode ser endereçada (a URL é https://<ref>.supabase.co).

COMO RESOLVER (escolha uma):
 1) Crie um PAT em https://supabase.com/dashboard/account/tokens e rode:
      SUPABASE_ACCESS_TOKEN=sbp_xxx SUPABASE_PROJECT_REF=SEU_REF \\
        npm run db:apply
 2) Use a conexão direta (Settings → Database → Connection string):
      DATABASE_URL="postgresql://postgres.<ref>:SENHA@aws-0-<região>.pooler.supabase.com:6543/postgres" \\
        npm run db:apply      # requer psql instalado (pkg install postgresql)
 3) Cole o schema.sql manualmente no SQL Editor do painel Supabase.
 4) Faça deploy da função SQL e rode via REST com a secret key (não cobre DDL).
────────────────────────────────────────────────────────────────
Depois de aplicar, popule os dados de amostra:
      SUPABASE_URL=https://<ref>.supabase.co \\
      SUPABASE_SECRET_KEY=sb_secret_... node scripts/seed-arc.mjs
(ou com --dry-run primeiro, para validar sem enviar nada)`);
}

// ------------------------------------------------------------------- execução
if (tokenPat && ref) {
  const ok = await aplicarViaManagementApi();
  if (!ok) process.exit(1);
} else if (databaseUrl) {
  const ok = await aplicarViaPsql();
  if (!ok) {
    ajuda();
    process.exit(1);
  }
} else {
  ajuda();
  process.exit(2);
}
