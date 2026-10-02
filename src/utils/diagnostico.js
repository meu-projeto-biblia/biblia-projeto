/**
 * ============================================================================
 *  diagnostico.js — o app CONTA o que acontece no aparelho (sem DOM)
 *
 *  POR QUE ISTO EXISTE: dois problemas do dono não podiam ser reproduzidos de
 *  fora (o “voltar” fechando o app/aba e as notificações que não chegavam). Em
 *  vez de seguir no palpite, o app grava no banco (`public.diagnosticos`) cada
 *  decisão de “voltar” — tela, ação, profundidade da trilha e **se o navegador
 *  aceitou o `pushState`** — e cada erro ao ativar notificação. Assim o dono
 *  (ou quem dá manutenção) lê os dados reais do aparelho.
 *
 *  Regras: fila em memória, envio em lote (não atrapalha a navegação), silencioso
 *  se falhar (nunca quebra o app) e só INSERT (o app não lê diagnósticos).
 * ============================================================================
 */
import { supabaseConfigurado, query } from '../services/supabaseClient.js';
import { getDeviceId } from './device.js';

const fila = [];
let enviando = false;

/** Guarda um evento. Envia em lote quando junta alguns (ou no pagehide). */
export function registrarDiagnostico(tipo, dados = {}) {
  try {
    fila.push({ tipo: String(tipo || 'evento'), dados, quando: new Date().toISOString() });
    if (fila.length >= 10) enviarDiagnosticos();
  } catch {
    /* diagnóstico nunca pode atrapalhar o app */
  }
}

/** Envia a fila para `public.diagnosticos` (silencioso; nunca lança). */
export async function enviarDiagnosticos() {
  if (enviando || !fila.length || !supabaseConfigurado) return 0;
  enviando = true;
  const lote = fila.splice(0, fila.length);
  try {
    const device = getDeviceId();
    const { error } = await query((sb) => sb.from('diagnosticos').insert(
      lote.map((item) => ({ device, tipo: item.tipo, dados: { ...item.dados, quando: item.quando } })),
    ));
    if (error) throw new Error(error.message);
    return lote.length;
  } catch {
    // sem rede/tabela: devolve para a fila (tenta no próximo evento)
    if (fila.length < 200) fila.unshift(...lote);
    return 0;
  } finally {
    enviando = false;
  }
}
