/**
 * ============================================================================
 *  supabaseClient.js — cliente Supabase (Etapa 2.4)
 *
 *  A configuração pode vir de DOIS lugares, nesta ordem de precedência:
 *    1. Aparelho → Ajustes → “Conexão Supabase” (LocalStorage, chave publicável)
 *    2. Build    → .env: VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
 *
 *  NUNCA use aqui a secret key (sb_secret_...) nem service_role: tudo que entra
 *  no bundle é público e a secret key ignora o RLS (acesso total ao banco).
 * ============================================================================
 */
import { storageGetJSON, storageSetJSON, storageRemove } from '../utils/device.js';

const CHAVE_CONFIG = 'biblia.supabase.config';

const OPCOES_CLIENTE = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { headers: { 'x-application-name': 'projeto-biblia-pwa' } },
  db: { schema: 'public' },
  realtime: { params: { eventsPerSecond: 1 } },
};

const urlEnv = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const chaveEnv = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

const pareceUrl = (u) => /^https?:\/\//.test(String(u || '')) && !String(u).includes('SEU-PROJETO');

/** Classifica a chave: 'publica' | 'secreta' | 'desconhecida' (com análise de JWT). */
export function classificarChave(chave) {
  const k = String(chave || '').trim();
  if (!k) return 'desconhecida';
  if (k.startsWith('sb_secret_')) return 'secreta';
  if (k.startsWith('sb_publishable_')) return 'publica';
  if (k.split('.').length === 3) {
    try {
      const corpo = k.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = JSON.parse(atob(corpo.padEnd(Math.ceil(corpo.length / 4) * 4, '=')));
      if (json.role === 'service_role' || json.role === 'supabase_admin') return 'secreta';
      if (json.role === 'anon' || json.role === 'authenticated') return 'publica';
    } catch {
      return 'desconhecida';
    }
  }
  return 'desconhecida';
}

export let supabaseConfigurado = false;
export let supabase = null;
let estadoConfig = { url: '', anonKey: '', origem: 'nenhuma' };
let clienteCriado = null; // cliente do Supabase (criado sob demanda)

/**
 * Cria o cliente Supabase NA PRIMEIRA USO.
 *
 * A biblioteca (@supabase/supabase-js, ~210 KB) é importada dinamicamente:
 * quem só lê a Bíblia (offline, favoritos locais) nunca baixa esse código —
 * o app abre mais rápido e o chunk só aparece quando há chamada de rede.
 */
async function obterCliente() {
  if (clienteCriado) return clienteCriado;
  if (!supabaseConfigurado) return null;
  const { createClient } = await import('@supabase/supabase-js');
  clienteCriado = createClient(estadoConfig.url, estadoConfig.anonKey, OPCOES_CLIENTE);
  supabase = clienteCriado;
  return clienteCriado;
}

function aplicarConfiguracao({ url, anonKey, origem }) {
  if (pareceUrl(url) && anonKey) {
    estadoConfig = { url: String(url).replace(/\/$/, ''), anonKey, origem };
    supabaseConfigurado = true;
    clienteCriado = null; // será criado sob demanda
    supabase = null;
    return true;
  }
  estadoConfig = { url: '', anonKey: '', origem: 'nenhuma' };
  supabase = null;
  clienteCriado = null;
  supabaseConfigurado = false;
  return false;
}

/** Configuração em uso (URL, chave e de onde veio). */
export function configuracaoAtual() {
  return { ...estadoConfig };
}

/**
 * Configura o Supabase em runtime (chave PUBLICÁVEL apenas) e testa a conexão.
 * @returns {Promise<{ok:boolean, motivo?:string, latencia?:number, livros?:number}>}
 */
export async function configurarSupabase({ url, anonKey }) {
  const tipo = classificarChave(anonKey);
  if (tipo === 'secreta') {
    return { ok: false, motivo: 'chave secreta recusada (use a publicável/anon)' };
  }
  if (!pareceUrl(url)) return { ok: false, motivo: 'URL inválida' };

  aplicarConfiguracao({ url, anonKey, origem: 'local' });
  storageSetJSON(CHAVE_CONFIG, { url: estadoConfig.url, anonKey });
  const teste = await testarConexao();
  if (!teste.ok) {
    // Não persiste configuração que não funciona.
    storageRemove(CHAVE_CONFIG);
    const voltouParaEnv = aplicarConfiguracao({ url: urlEnv, anonKey: chaveEnv, origem: 'env' });
    return { ...teste, revertido: true, voltouParaEnv };
  }
  return teste;
}

/** Remove a configuração do aparelho e volta para a do .env (se existir). */
export function desconectarSupabase() {
  storageRemove(CHAVE_CONFIG);
  aplicarConfiguracao({ url: urlEnv, anonKey: chaveEnv, origem: 'env' });
  return configuracaoAtual();
}

/** Faz um ping leve contando livros (usado no teste do painel). */
export async function testarConexao({ timeoutMs = 8000 } = {}) {
  const sb = await obterCliente();
  if (!sb) return { ok: false, motivo: 'sem configuração' };
  const inicio = performance.now();
  try {
    const controlador = new AbortController();
    const timer = setTimeout(() => controlador.abort(), timeoutMs);
    const { count, error } = await sb
      .from('livros')
      .select('id', { count: 'exact', head: true })
      .abortSignal(controlador.signal);
    clearTimeout(timer);
    const latencia = Math.round(performance.now() - inicio);
    if (error) return { ok: false, motivo: error.message, latencia };
    return { ok: true, latencia, livros: count ?? 0 };
  } catch (error) {
    return { ok: false, motivo: error?.message || String(error) };
  }
}

// Configuração inicial: aparelho primeiro, depois o .env do build.
(function carregarConfigInicial() {
  const local = storageGetJSON(CHAVE_CONFIG, null);
  if (local?.url && local?.anonKey && classificarChave(local.anonKey) !== 'secreta') {
    aplicarConfiguracao({ ...local, origem: 'local' });
    return;
  }
  if (chaveEnv && classificarChave(chaveEnv) === 'secreta') {
    console.error(
      '[supabase] A chave em VITE_SUPABASE_ANON_KEY é SECRETA. ' +
        'Troque pela chave pública (publishable/anon) imediatamente.',
    );
    return;
  }
  aplicarConfiguracao({ url: urlEnv, anonKey: chaveEnv, origem: 'env' });
})();

/**
 * Executa uma query com tratamento de erro uniforme.
 * Em ambiente sem configuração retorna `{ data: null, error }` em vez de lançar.
 */
export async function query(fn, { contexto = 'supabase' } = {}) {
  const sb = await obterCliente();
  if (!sb) {
    return {
      data: null,
      error: new Error(`Supabase não configurado (Ajustes → Conexão Supabase) — ${contexto}`),
    };
  }
  try {
    const { data, error } = await fn(sb);
    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    if (import.meta.env.DEV) console.warn(`[supabase:${contexto}]`, error?.message || error);
    return { data: null, error };
  }
}

/** Alias mantido para o indicador de conexão da UI. */
export const checarConexaoSupabase = testarConexao;

/** URL em uso no momento (do .env ou da configuração do aparelho). */
export function supabaseUrl() {
  return estadoConfig.url;
}
