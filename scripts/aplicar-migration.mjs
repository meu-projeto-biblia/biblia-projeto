/**
 * ============================================================================
 *  aplicar-migration.mjs — aplica os SQL de data/migrations/ em ordem (npm run db:migrar)
 *
 *  Mesmas credenciais de `apply-schema.mjs`:
 *    • DATABASE_URL (pooler IPv4 ou conexão direta) → usa `psql`
 *    • ou SUPABASE_ACCESS_TOKEN (PAT sbp_...) + SUPABASE_PROJECT_REF → Management API
 *
 *  Opções: --dry-run (lista e não executa) · --arquivo=nome.sql (só um)
 * ============================================================================
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const executar = promisify(execFile);
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASTA = path.join(RAIZ, 'data', 'migrations');

function lerEnv(caminho) {
  if (!existsSync(caminho)) return {};
  const saida = {};
  for (const linha of readFileSync(caminho, 'utf8').split('\n')) {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith('#')) continue;
    const igual = limpa.indexOf('=');
    if (igual < 1) continue;
    let valor = limpa.slice(igual + 1).trim().replace(/^["']|["']$/g, '');
    saida[limpa.slice(0, igual).trim()] = valor;
  }
  return saida;
}

const env = {
  ...lerEnv(path.join(RAIZ, '.env')),
  ...lerEnv(path.join(RAIZ, '.env.local')),
  ...process.env,
};

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);

const dryRun = Boolean(args['dry-run']);
const databaseUrl = env.DATABASE_URL || '';
const tokenPat = env.SUPABASE_ACCESS_TOKEN || '';
const ref = env.SUPABASE_PROJECT_REF || '';

if (!existsSync(PASTA)) {
  console.error(`✖ Pasta de migrations não encontrada: ${PASTA}`);
  process.exit(1);
}

const arquivos = readdirSync(PASTA)
  .filter((f) => f.endsWith('.sql'))
  .filter((f) => (args.arquivo ? f === String(args.arquivo) : true))
  .sort();

if (!arquivos.length) {
  console.log('Nenhuma migration para aplicar.');
  process.exit(0);
}

console.log('════════════════════════════════════════════════════════════');
console.log(' Projeto Bíblia — migrations');
console.log('════════════════════════════════════════════════════════════');
arquivos.forEach((a) => console.log(`  • ${a}`));
console.log('');

if (dryRun) {
  console.log('DRY-RUN: nada foi executado.');
  process.exit(0);
}

for (const arquivo of arquivos) {
  const caminho = path.join(PASTA, arquivo);
  console.log(`→ ${arquivo}`);
  if (databaseUrl) {
    try {
      const { stdout, stderr } = await executar(
        'psql',
        [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', caminho],
        { maxBuffer: 12 * 1024 * 1024 },
      );
      (stdout || '').trim().split('\n').slice(-14).forEach((l) => console.log(`   ${l}`));
      if (stderr) (stderr || '').trim().split('\n').slice(-8).forEach((l) => console.log(`   ${l}`));
    } catch (erro) {
      console.error(`✖ Falhou ${arquivo}:`, String(erro.stderr || erro.message).slice(0, 600));
      process.exit(1);
    }
  } else if (tokenPat && ref) {
    const sql = readFileSync(caminho, 'utf8');
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenPat}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql }),
    });
    const texto = await res.text();
    if (!res.ok) {
      console.error(`✖ Management API HTTP ${res.status}: ${texto.slice(0, 400)}`);
      process.exit(1);
    }
    console.log('   ✔ aplicada via Management API');
  } else {
    console.error(`✖ Sem credenciais: defina DATABASE_URL ou SUPABASE_ACCESS_TOKEN + SUPABASE_PROJECT_REF.`);
    process.exit(2);
  }
}

console.log('\n✔ Migrations aplicadas.');
console.log('  Próximo passo:  npm run db:apply   (recria as RPCs/policies com os nomes novos)');
