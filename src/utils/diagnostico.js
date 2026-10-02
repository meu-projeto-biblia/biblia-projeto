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
import { supabaseConfigurado, configuracaoAtual } from '../services/supabaseClient.js';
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

/** Corpo JSON do lote (uma linha por evento). */
function loteJson(lote) {
  const device = getDeviceId();
  return JSON.stringify(
    lote.map((item) => ({ device, tipo: item.tipo, dados: { ...item.dados, quando: item.quando } })),
  );
}

/**
 * Envia a fila para `public.diagnosticos`.
 *
 * ⚠️ POR QUE NÃO USO O CLIENTE DO SUPABASE AQUI: ele não deixa passar
 * `keepalive`, e sem isso um evento disparado **no momento do bug** se perde —
 * a página é destruída antes de a requisição terminar (foi exatamente o que
 * aconteceu: o dono testou, o app fechou e **nenhum evento chegou** ✗).
 * Com `keepalive: true` a requisição sobrevive ao fechamento.
 *
 * @param {{ keepalive?: boolean }} [opcoes]
 */
export async function enviarDiagnosticos({ keepalive = false } = {}) {
  if (enviando || !fila.length || !supabaseConfigurado) return 0;
  const { url, anonKey } = configuracaoAtual();
  if (!url || !anonKey) return 0;
  enviando = true;
  const lote = fila.splice(0, fila.length);
  try {
    const resposta = await fetch(`${url}/rest/v1/diagnosticos`, {
      method: 'POST',
      keepalive,
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        Prefer: 'return=minimal',
      },
      body: loteJson(lote),
    });
    if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
    return lote.length;
  } catch {
    if (fila.length < 200) fila.unshift(...lote); // tenta de novo depois
    return 0;
  } finally {
    enviando = false;
  }
}

/**
 * Envio de EMERGÊNCIA (fechamento/segundo plano): `sendBeacon` não é cancelado
 * quando a página morre — é o único caminho que salva os eventos do momento em
 * que o app fecha sozinho. A chave vai na query porque o beacon não aceita
 * cabeçalhos.
 */
export function enviarDiagnosticosAoSair() {
  if (!fila.length || !supabaseConfigurado) return false;
  const { url, anonKey } = configuracaoAtual();
  if (!url || !anonKey || typeof navigator?.sendBeacon !== 'function') return false;
  try {
    const lote = fila.splice(0, fila.length);
    const corpo = new Blob([loteJson(lote)], { type: 'application/json' });
    const ok = navigator.sendBeacon(
      `${url}/rest/v1/diagnosticos?apikey=${encodeURIComponent(anonKey)}`,
      corpo,
    );
    if (!ok) fila.unshift(...lote);
    return Boolean(ok);
  } catch {
    return false;
  }
}
