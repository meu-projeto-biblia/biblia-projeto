/**
 * ============================================================================
 *  supabaseClient.js — cliente Supabase (Etapa 2.4)
 *  Consome APENAS chaves públicas via .env (prefixo VITE_).
 *  NUNCA coloque aqui a secret key (sb_secret_...) nem service_role:
 *  tudo que começa com VITE_ vai para o bundle do navegador.
 * ============================================================================
 */
import { createClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

/** true quando o .env tem URL e chave pública válidas. */
export const supabaseConfigurado = Boolean(
  url && anonKey && /^https?:\/\//.test(url) && !url.includes('SEU-PROJETO'),
);

/** Guarda de segurança: nunca inicializar com chave secreta vazando ao cliente. */
if (anonKey.startsWith('sb_secret_') || anonKey.startsWith('service_role')) {
  console.error(
    '[supabase] A chave configurada em VITE_SUPABASE_ANON_KEY é uma chave SECRETA. ' +
      'Troque pela chave pública (anon/publishable) imediatamente.',
  );
}

export const supabase = supabaseConfigurado
  ? createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { 'x-application-name': 'projeto-biblia-pwa' } },
      db: { schema: 'public' },
      realtime: { params: { eventsPerSecond: 1 } },
    })
  : null;

/**
 * Executa uma query com tratamento de erro uniforme.
 * Em ambiente sem configuração retorna `{ data: null, error }` em vez de lançar.
 */
export async function query(fn, { contexto = 'supabase' } = {}) {
  if (!supabase) {
    return { data: null, error: new Error(`Supabase não configurado (.env ausente) — ${contexto}`) };
  }
  try {
    const { data, error } = await fn(supabase);
    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    if (import.meta.env.DEV) console.warn(`[supabase:${contexto}]`, error?.message || error);
    return { data: null, error };
  }
}

/** Ping leve usado pelo indicador de conexão da UI. */
export async function checarConexaoSupabase({ timeoutMs = 6000 } = {}) {
  if (!supabase) return { ok: false, motivo: 'sem-configuracao' };
  const inicio = performance.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const { error } = await supabase
      .from('livros')
      .select('id', { count: 'exact', head: true })
      .abortSignal(controller.signal);
    clearTimeout(timer);
    if (error) return { ok: false, motivo: error.message, latencia: Math.round(performance.now() - inicio) };
    return { ok: true, latencia: Math.round(performance.now() - inicio) };
  } catch (error) {
    return { ok: false, motivo: error?.message || String(error) };
  }
}

export const SUPABASE_URL = url;
