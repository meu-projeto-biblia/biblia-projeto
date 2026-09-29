/**
 * ============================================================================
 *  gate.js — portaria do app (soft gate por aparelho) + painel do dono
 *
 *  • Cada aparelho tem um `device` (UUID no LocalStorage) e chama
 *    `rpc_gate_verificar` ao abrir: cria a solicitação quando é novo e
 *    devolve o status (pendente/permitido/bloqueado).
 *  • O dono entra na rota `#/painel` com USUÁRIO + SENHA (o hash SHA-256 fica no
 *    Supabase, do lado servidor — nunca no bundle do app, que é público) e
 *    aprova/bloqueia aparelhos; a senha fica só no aparelho dele.
 *  • É um gate SOCIAL (sem servidor extra): inibe acesso casual/indexação —
 *    não é barreira de segurança contra alguém técnico (ver migration
 *    20260929_02_gate_acessos.sql).
 * ============================================================================
 */
import { supabaseConfigurado, query } from './supabaseClient.js';
import { getDeviceId, storageGetJSON, storageSetJSON, storageRemove } from '../utils/device.js';

const CHAVE_CACHE = 'biblia.gate.cache';
const CHAVE_ADMIN = 'biblia.gate.admin';

/** Modelo do aparelho (UA-Data quando existe; senão, heurística do UA). */
export function modeloDoAparelho() {
  const dados = navigator.userAgentData;
  if (dados?.model) return `${dados.platform || ''} ${dados.model}`.trim();
  const ua = navigator.userAgent || '';
  const android = ua.match(/Android[^;]*;\s*([^;)]+)/i);
  if (android) return android[1].trim();
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'aparelho';
}

export function tokenDoPainel() {
  return storageGetJSON(CHAVE_ADMIN, null) || null;
}

export function temPainelLocal() {
  return Boolean(tokenDoPainel());
}

/** Valida usuário + senha no Supabase e guarda a senha só neste aparelho. */
export async function entrarNoPainel(usuario, senha) {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_login', { p_user: usuario, p_token: senha }),
  );
  if (error) throw new Error(error.message);
  if (!data) return false;
  storageSetJSON(CHAVE_ADMIN, senha);
  return true;
}

export function sairDoPainel() {
  storageRemove(CHAVE_ADMIN);
}

/**
 * Verifica o acesso deste aparelho (e faz heartbeat quando liberado).
 * Sem Supabase configurado — ou sem a função aplicada no banco — o gate fica
 * inativo (o app segue funcionando normalmente).
 */
export async function verificarAcesso() {
  if (!supabaseConfigurado) return { status: 'sem-gate' };
  const cache = storageGetJSON(CHAVE_CACHE, null);

  if (!navigator.onLine) {
    // Offline: mantém o último estado conhecido (não trava quem já foi liberado).
    return cache ? { ...cache, offline: true } : { status: 'pendente', offline: true };
  }

  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_verificar', {
      p_device: getDeviceId(),
      p_modelo: modeloDoAparelho(),
      p_user_agent: (navigator.userAgent || '').slice(0, 300),
    }),
  );

  if (error || !data) {
    const mensagem = error?.message || '';
    if (/could not find the function|does not exist/i.test(mensagem)) {
      return { status: 'sem-gate' }; // migration ainda não aplicada
    }
    return cache ? { ...cache, offline: true } : { status: 'sem-gate' };
  }

  const info = Array.isArray(data) ? data[0] : data;
  storageSetJSON(CHAVE_CACHE, {
    status: info.status,
    ip: info.ip,
    modelo: info.modelo,
    vistoEm: Date.now(),
  });
  return info;
}

/** Aparelho do dono com a senha salva: aprova a si mesmo e entra. */
export async function autoAprovarSeAdmin() {
  if (!temPainelLocal()) return false;
  const info = await verificarAcesso();
  if (info.status === 'permitido' || info.status === 'sem-gate') return true;
  if (info.status === 'pendente' && info.device) {
    await painelDefinir(info.device, 'permitido');
    storageRemove(CHAVE_CACHE);
    return true;
  }
  return false;
}

/** Painel: lista de aparelhos (precisa da senha). */
export async function painelListar() {
  const { data, error } = await query((sb) => sb.rpc('rpc_gate_listar', { p_token: tokenDoPainel() }));
  if (error) throw new Error(error.message);
  return data || [];
}

/** Painel: muda o status de um aparelho. */
export async function painelDefinir(device, status) {
  const { error } = await query((sb) =>
    sb.rpc('rpc_gate_definir', { p_token: tokenDoPainel(), p_device: device, p_status: status }),
  );
  if (error) throw new Error(error.message);
}

/** Painel: resumo (para o “sino” de novos pedidos). */
export async function painelResumo(desde) {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_resumo', { p_token: tokenDoPainel(), p_desde: desde || null }),
  );
  if (error) throw new Error(error.message);
  const r = Array.isArray(data) ? data[0] : data;
  return r || { pendentes: 0, novos: 0, permitidos: 0, bloqueados: 0 };
}
