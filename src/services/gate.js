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
import { getDeviceId, setDeviceId, storageGetJSON, storageSetJSON, storageRemove } from '../utils/device.js';
import { ehRobo } from '../utils/robos.js';

const CHAVE_CACHE = 'biblia.gate.cache';
const CHAVE_ADMIN = 'biblia.gate.admin';

/**
 * Modelo do aparelho — pede ao navegador os dados de alta entropia
 * (`userAgentData.getHighEntropyValues`, como as redes sociais fazem) e, se não
 * houver, cai na heurística do User-Agent.
 *
 * O Chrome moderno esconde o modelo no UA (manda “K”): por isso o Client Hints
 * é o caminho que mostra o nome de verdade (ex.: “Android Pixel 7”).
 */
export async function modeloDoAparelho() {
  const dados = navigator.userAgentData;
  if (dados?.getHighEntropyValues) {
    try {
      const altos = await dados.getHighEntropyValues(['model', 'platform']);
      const modelo = String(altos?.model || '').trim();
      const plataforma = String(altos?.platform || dados.platform || '').trim();
      if (modelo && modelo.toUpperCase() !== 'K') return `${plataforma} ${modelo}`.trim();
      if (plataforma) return plataforma; // desktop: só a plataforma
    } catch {
      /* navegador sem suporte — segue para o User-Agent */
    }
  }
  const ua = navigator.userAgent || '';
  const android = ua.match(/Android[^;]*;\s*([^;)]+)/i);
  const doUa = android ? android[1].trim() : '';
  if (doUa && doUa.toUpperCase() !== 'K') return doUa;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'aparelho';
}

/**
 * Cidade/região aproximada (do próprio IP) — mostrada no painel ao lado do IP.
 * Serviço gratuito e sem cadastro; o resultado fica 24 h no aparelho e, se a
 * consulta falhar, devolve null (nada quebra).
 */
export async function localizacaoAproximada() {
  const cache = storageGetJSON('biblia.gate.local', null);
  if (cache?.quando && Date.now() - cache.quando < 24 * 3600 * 1000) return cache.valor;
  try {
    const controlador = new AbortController();
    const timer = setTimeout(() => controlador.abort(), 4500);
    const dados = await fetch('https://ipwho.is/?fields=success,city,region,country', {
      signal: controlador.signal,
    }).then((r) => r.json());
    clearTimeout(timer);
    const partes = [dados?.city, dados?.region || dados?.country].filter(Boolean);
    const valor = partes.length ? partes.join(' · ') : null;
    if (valor) storageSetJSON('biblia.gate.local', { valor, quando: Date.now() });
    return valor || cache?.valor || null;
  } catch {
    return cache?.valor || null;
  }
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

  // Crawler não é “aparelho novo”: não gasta consulta de localização, não entra
  // na fila e não dispara notificação. O servidor repete a checagem (protege
  // versões antigas do app), então aqui é só o caminho mais curto.
  if (ehRobo()) return { status: 'bloqueado', robo: true };

  const cache = storageGetJSON(CHAVE_CACHE, null);

  if (!navigator.onLine) {
    // Offline: mantém o último estado conhecido (não trava quem já foi liberado).
    return cache ? { ...cache, offline: true } : { status: 'pendente', offline: true };
  }

  const [modelo, local] = await Promise.all([
    modeloDoAparelho().catch(() => null),
    localizacaoAproximada().catch(() => null),
  ]);
  const deviceId = getDeviceId();

  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_verificar', {
      p_device: deviceId,
      p_modelo: modelo,
      p_user_agent: (navigator.userAgent || '').slice(0, 300),
      p_local: local,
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
  // Resposta vazia (não deveria acontecer: a RPC cria o registro): mantém o
  // último estado conhecido — e, sem cache nenhum, cai na portaria normal.
  if (!info) return cache ? { ...cache, offline: true } : { status: 'pendente' };

  // Guia anônima: o servidor reaproveitou um pedido PENDENTE do mesmo
  // IP+navegador e devolveu o `device` antigo. Adota esse UUID para que as
  // próximas aberturas atualizem o MESMO pedido (sem criar outro/notificar).
  if (info.status === 'pendente' && info.device && info.device !== deviceId) {
    setDeviceId(info.device);
  }

  storageSetJSON(CHAVE_CACHE, {
    status: info.status,
    ip: info.ip,
    modelo: info.modelo,
    local: info.local,
    criado_em: info.criado_em,
    vistoEm: Date.now(),
  });
  return info;
}

/**
 * Busca as chaves de IA compartilhadas (gravadas no banco pelo dono).
 * A portaria só entrega para aparelho aprovado.
 *
 * @returns {Promise<Array|null>} lista de chaves · **null** quando NÃO deu para
 *   consultar (aí quem chamou não mexe no que já existe no aparelho).
 */
export async function buscarChavesIA() {
  if (!supabaseConfigurado) return null;
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_ia_chave', { p_device: getDeviceId() }),
  );
  if (error || !data) return null; // sem migration / falha de rede: não mexe
  const linhas = Array.isArray(data) ? data : [data];
  return linhas
    .filter((linha) => linha?.chave)
    .map((linha) => ({
      provedor: linha.provedor || 'groq',
      chave: linha.chave,
      modelo: linha.modelo || null,
    }));
}

/**
 * Último estado conhecido deste aparelho (cache local da portaria).
 * Serve para abrir o app na hora, sem esperar a rede (a verificação de verdade
 * continua rodando em segundo plano).
 */
export function acessoLembrado() {
  // Um robô nunca abre o app por um cache que tenha sobrado no perfil.
  if (ehRobo()) return null;
  return storageGetJSON(CHAVE_CACHE, null);
}

/**
 * Marca este aparelho como liberado no cache local (sem esperar a rede).
 * Usado quando um código de acesso válido libera a portaria.
 */
export function lembrarAcessoPermitido(extra = {}) {
  storageSetJSON(CHAVE_CACHE, { ...extra, status: 'permitido', vistoEm: Date.now() });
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

/** Painel: remove pedidos pendentes repetidos (mantém o mais recente). */
export async function painelLimparRepetidos() {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_gate_limpar_repetidos', { p_token: tokenDoPainel() }),
  );
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}

// ---------------------------------------------------------------------------
// Notificação padrão do celular (Web Push): o dono ativa no painel e recebe o
// aviso — no Android quem entrega é o FCM (Google); no iPhone, com o app na
// tela inicial, é o serviço da Apple. Nada de app extra.
// ---------------------------------------------------------------------------

/** Registro do Service Worker pronto (com prazo, para não travar o botão). */
function registroPronto() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, rejeitar) =>
      setTimeout(() => rejeitar(new Error('serviço de fundo indisponível')), 5000)),
  ]);
}

/** Chave pública VAPID (base64url) → bytes para o pushManager. */
function base64UrlParaBytes(texto) {
  const limpo = (texto || '').replace(/-/g, '+').replace(/_/g, '/');
  const base64 = limpo.padEnd(Math.ceil(limpo.length / 4) * 4, '=');
  const bruto = atob(base64);
  return Uint8Array.from(bruto, (c) => c.charCodeAt(0));
}

/** Estado local deste aparelho: 'ativa' | 'desligada' | 'negada' | 'indisponivel'. */
export async function notificacoesEstado() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'indisponivel';
  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') return 'negada';
  try {
    const registro = await registroPronto();
    const inscricao = await registro.pushManager.getSubscription();
    return inscricao ? 'ativa' : 'desligada';
  } catch {
    return 'desligada';
  }
}

/** Ativa a notificação padrão neste aparelho (permissão + inscrição + banco). */
export async function notificacoesAtivar() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('este navegador não suporta notificações');
  }
  const cfg = await painelPushConfig();
  if (!cfg.publica) throw new Error('chave de notificação ausente no servidor');
  const permissao = await Notification.requestPermission();
  if (permissao !== 'granted') throw new Error('permissão negada — libere as notificações do site');
  const registro = await registroPronto();
  let inscricao = await registro.pushManager.getSubscription();
  if (!inscricao) {
    inscricao = await registro.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlParaBytes(cfg.publica),
    });
  }
  const dados = inscricao.toJSON();
  const modelo = await modeloDoAparelho().catch(() => null);
  const { error } = await query((sb) =>
    sb.rpc('rpc_push_inscrever', {
      p_token: tokenDoPainel(),
      p_device: getDeviceId(),
      p_endpoint: dados.endpoint,
      p_p256dh: dados.keys?.p256dh || '',
      p_auth: dados.keys?.auth || '',
      p_modelo: modelo,
      p_plataforma: plataformaDoAparelho(),
    }),
  );
  if (error) throw new Error(error.message);
  return true;
}

/** Desliga a notificação neste aparelho (remove a inscrição local e no banco). */
export async function notificacoesDesativar() {
  try {
    const registro = await registroPronto();
    const inscricao = await registro.pushManager.getSubscription();
    if (inscricao) await inscricao.unsubscribe();
  } catch {
    /* segue para remover no banco */
  }
  const { error } = await query((sb) =>
    sb.rpc('rpc_push_remover', { p_token: tokenDoPainel(), p_device: getDeviceId() }),
  );
  if (error) throw new Error(error.message);
}

/** Painel: configuração (chave pública VAPID + estado + quantos inscritos). */
export async function painelPushConfig() {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_push_config', { p_token: tokenDoPainel() }),
  );
  if (error) throw new Error(error.message);
  const r = Array.isArray(data) ? data[0] : data;
  return r || { publica: null, ativo: false, inscritos: 0 };
}

/** Painel: aparelhos inscritos (quem está recebendo a notificação). */
export async function painelPushListar() {
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_push_listar', { p_token: tokenDoPainel() }),
  );
  if (error) throw new Error(error.message);
  return data || [];
}

/** Painel: envia um teste (todos ou um aparelho específico). */
export async function painelPushTestar(device) {
  const { error } = await query((sb) =>
    sb.rpc('rpc_push_testar', { p_token: tokenDoPainel(), p_device: device || null }),
  );
  if (error) throw new Error(error.message);
}

/** Painel: remove a inscrição de um aparelho. */
export async function painelPushRemover(device) {
  const { error } = await query((sb) =>
    sb.rpc('rpc_push_remover', { p_token: tokenDoPainel(), p_device: device }),
  );
  if (error) throw new Error(error.message);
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
  const modelo = await modeloDoAparelho().catch(() => null);
  const { error } = await query((sb) =>
    sb.rpc('rpc_gate_registrar_dono', {
      p_token: tokenDoPainel(),
      p_device: getDeviceId(),
      p_modelo: modelo,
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
