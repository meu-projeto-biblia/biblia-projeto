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

/** Painel: exclui um aparelho da lista (se abrir de novo, pede acesso outra vez). */
export async function painelExcluir(device) {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_excluir', { p_token: tokenDoPainel(), p_device: device }),
  );
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}

/** Painel: exclui em lote os aparelhos de um status (ex.: os bloqueados). */
export async function painelLimpar(status = 'bloqueado') {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_limpar', { p_token: tokenDoPainel(), p_status: status }),
  );
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}

/** Plataforma do aparelho (o painel usa para identificar quem recebe). */
export function plataformaDoAparelho() {
  const dados = navigator.userAgentData;
  if (dados?.platform) return dados.platform;
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'outro';
}

/** Painel: canal de notificação (ntfy) + estado. */
export async function painelNotificacoes() {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_notificacoes', { p_token: tokenDoPainel() }),
  );
  if (error) throw new Error(error.message);
  const r = Array.isArray(data) ? data[0] : data;
  return r || { topico: null, ativo: false };
}

/** Painel: dispara uma notificação de teste para o canal do dono. */
export async function painelTestar() {
  const { error } = await query((sb) =>
    sb.rpc('rpc_gate_testar', { p_token: tokenDoPainel() }),
  );
  if (error) throw new Error(error.message);
}

/** Painel: registra este aparelho como “aparelho do dono”. */
export async function registrarPainelDono() {
  const { error } = await query((sb) =>
    sb.rpc('rpc_gate_registrar_dono', {
      p_token: tokenDoPainel(),
      p_device: getDeviceId(),
      p_modelo: modeloDoAparelho(),
      p_plataforma: plataformaDoAparelho(),
    }),
  );
  if (error) throw new Error(error.message);
}

/** Painel: aparelhos do dono (onde o painel já foi aberto). */
export async function painelDonos() {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_donos', { p_token: tokenDoPainel() }),
  );
  if (error) throw new Error(error.message);
  return data || [];
}

/** Painel: marca um aparelho do dono como “recebendo notificação”. */
export async function painelMarcarDono(device, notifOk) {
  const { error } = await query((sb) =>
    sb.rpc('rpc_gate_marcar_dono', {
      p_token: tokenDoPainel(),
      p_device: device,
      p_notif_ok: notifOk,
    }),
  );
  if (error) throw new Error(error.message);
}
