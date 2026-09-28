/**
 * ============================================================================
 *  render-deploy.mjs — cria/atualiza o serviço no Render via API (npm run deploy:render)
 *
 *  Fluxo: confere o repositório no GitHub → cria (ou reaproveita) um Static Site
 *  no Render apontando para ele → dispara o deploy → imprime o log/URL.
 *  Também configura o deploy automático (autoDeploy) para cada push em `main`.
 *
 *  Variáveis: RENDER_API_KEY (obrigatória), GITHUB_REPO (dono/repo) ou REPO_URL.
 *  Uso:
 *    RENDER_API_KEY=rnd_xxx GITHUB_REPO=usuario/repo node scripts/render-deploy.mjs
 *    ... --dry-run     (mostra o payload sem chamar a API)
 *    ... --nome=meu-app
 * ============================================================================
 */
const API = 'https://api.render.com/v1';
const BRANCH = 'main';

function lerEnvArquivo(texto) {
  const saida = {};
  for (const linha of String(texto || '').split('\n')) {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith('#')) continue;
    const igual = limpa.indexOf('=');
    if (igual < 1) continue;
    saida[limpa.slice(0, igual).trim()] = limpa.slice(igual + 1).trim();
  }
  return saida;
}

async function carregarEnv() {
  const { readFileSync, existsSync } = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const acumulado = {};
  for (const arquivo of ['.env.example', '.env', '.env.local']) {
    const caminho = path.join(raiz, arquivo);
    if (existsSync(caminho)) Object.assign(acumulado, lerEnvArquivo(readFileSync(caminho, 'utf8')));
  }
  return { ...acumulado, ...process.env };
}

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);

const env = await carregarEnv();
const chave = env.RENDER_API_KEY || '';
const repo = env.GITHUB_REPO || '';
const nomeServico = String(args.nome || 'projeto-biblia');
const dryRun = Boolean(args['dry-run']);

if (!chave || !repo) {
  console.error(`✖ Faltam credenciais.
  RENDER_API_KEY : ${chave ? 'ok' : 'AUSENTE'}
  GITHUB_REPO    : ${repo || 'AUSENTE'}   (formato: usuario/repositorio)

Exemplo:
  RENDER_API_KEY=rnd_xxx GITHUB_REPO=meu-projeto-biblia/projeto-biblia \\
    node scripts/render-deploy.mjs`);
  process.exit(2);
}

const cabecalhos = {
  Authorization: `Bearer ${chave}`,
  Accept: 'application/json',
  'Content-Type': 'application/json',
};

async function api(caminho, opcoes = {}) {
  const res = await fetch(`${API}${caminho}`, { ...opcoes, headers: { ...cabecalhos, ...(opcoes.headers || {}) } });
  const texto = await res.text();
  let json = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, texto };
}

console.log('════════════════════════════════════════════════════════════');
console.log(' Projeto Bíblia — deploy no Render (Static Site)');
console.log('════════════════════════════════════════════════════════════');

// 1) owner (workspace) e serviços existentes
const donos = await api('/owners?limit=1');
if (!donos.ok) {
  console.error(`✖ Não foi possível listar workspaces (HTTP ${donos.status}): ${donos.texto.slice(0, 200)}`);
  process.exit(1);
}
const ownerId = donos.json?.[0]?.owner?.id;
console.log(` Owner   : ${ownerId}`);
console.log(` Repo    : ${repo}`);
console.log(` Branch  : ${BRANCH}`);

const payload = {
  type: 'static_site',
  name: nomeServico,
  ownerId,
  repo: repo.startsWith('http') ? repo : `https://github.com/${repo}`,
  branch: BRANCH,
  autoDeploy: 'yes',
  buildCommand: 'npm install && npm run build',
  publishPath: 'dist',
  envVars: [
    { key: 'NODE_VERSION', value: '20.19.0' },
    { key: 'VITE_SUPABASE_URL', value: env.VITE_SUPABASE_URL || '' },
    { key: 'VITE_SUPABASE_ANON_KEY', value: env.VITE_SUPABASE_ANON_KEY || '' },
  ],
  headers: [
    { path: '/service-worker.js', name: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
    { path: '/index.html', name: 'Cache-Control', value: 'no-cache' },
  ],
};

if (dryRun) {
  console.log('\n[dry-run] payload que seria enviado para POST /services:\n');
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

const lista = await api('/services?limit=100');
const existente = (lista.json || [])
  .map((item) => item.service || item)
  .find((servico) => servico?.name === nomeServico || (servico?.repo || '').includes(repo.split('/').pop()));

let servico = existente;

if (existente) {
  console.log(`\n→ Serviço já existe (${existente.id}); atualizando configuração…`);
  const atual = await api(`/services/${existente.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  if (!atual.ok) console.warn(`  aviso: PATCH retornou HTTP ${atual.status} — seguindo para o deploy.`);
} else {
  console.log('\n→ Criando Static Site…');
  const criado = await api('/services', { method: 'POST', body: JSON.stringify(payload) });
  if (!criado.ok) {
    console.error(`✖ Falha ao criar serviço (HTTP ${criado.status}): ${criado.texto.slice(0, 400)}`);
    process.exit(1);
  }
  servico = criado.json?.service || criado.json;
}

console.log(`  serviceId : ${servico?.id}`);
console.log(`  dashboard : https://dashboard.render.com/static/${servico?.id}`);

// 2) Dispara o deploy e acompanha o status
const deploy = await api(`/services/${servico.id}/deploys`, {
  method: 'POST',
  body: JSON.stringify({ clearCache: 'do_not_clear' }),
});

if (!deploy.ok) {
  console.error(`\n✖ Falha ao disparar o deploy (HTTP ${deploy.status}): ${deploy.texto.slice(0, 300)}`);
  process.exit(1);
}

const idDeploy = deploy.json?.id;
console.log(`\n→ Deploy disparado: ${idDeploy}`);

let estado = deploy.json?.status || 'created';
for (let tentativa = 0; tentativa < 30; tentativa += 1) {
  // eslint-disable-next-line no-await-in-loop
  await new Promise((r) => setTimeout(r, 10000));
  // eslint-disable-next-line no-await-in-loop
  const consulta = await api(`/services/${servico.id}/deploys/${idDeploy}`);
  estado = consulta.json?.status || estado;
  console.log(`  [${tentativa + 1}/30] status: ${estado}`);
  if (['live', 'build_failed', 'canceled', 'update_failed'].includes(estado)) break;
}

console.log('\n════════════════════════════════════════════════════════════');
if (estado === 'live') {
  const url = (servico.serviceDetails?.url || '').replace(/\/$/, '');
  console.log(`✔ Publicado com sucesso em: ${url || 'https://<app>.onrender.com'}`);
  console.log('  Deploy automático: CADA push em main dispara um novo build.');
} else {
  console.log(`⚠ Estado final do deploy: ${estado}`);
  console.log(`  Logs: https://dashboard.render.com/static/${servico.id}/events`);
}
console.log('════════════════════════════════════════════════════════════');
