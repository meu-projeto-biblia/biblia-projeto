/**
 * ============================================================================
 *  avisos.js — aviso opcional antes de apagar um perfil inativo
 *
 *  O perfil (user_id) é apagado depois de 3 meses sem nenhum acesso. Quem
 *  quiser receber um aviso antes ativa, neste aparelho, uma inscrição de Web
 *  Push ligada ao PRÓPRIO código de acesso.
 *
 *  • O código é a credencial: a inscrição só é aceita com um código válido;
 *  • a inscrição fica em `avisos_inscricoes` (tabela fechada, só RPCs);
 *  • o GitHub Actions diário lê `rpc_limpeza_avisar`, envia o push e marca
 *    `perfis.aviso_em`; qualquer acesso válido antes dos 3 meses cancela.
 *
 *  Sem permissão de notificação, o perfil continua sendo limpo normalmente:
 *  o aviso é um opt-in, não uma condição para a limpeza.
 * ============================================================================
 */
import { supabaseConfigurado, query } from './supabaseClient.js';
import { getCodigoAcesso, getDeviceId } from '../utils/device.js';
import { modeloDoAparelho, plataformaDoAparelho } from './gate.js';

function registroPronto() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, rejeitar) =>
      setTimeout(() => rejeitar(new Error('serviço de fundo indisponível')), 5000)),
  ]);
}

function base64UrlParaBytes(texto) {
  const limpo = (texto || '').replace(/-/g, '+').replace(/_/g, '/');
  const base64 = limpo.padEnd(Math.ceil(limpo.length / 4) * 4, '=');
  const bruto = atob(base64);
  return Uint8Array.from(bruto, (c) => c.charCodeAt(0));
}

/** O navegador consegue receber Web Push? (No iPhone exige app na tela inicial.) */
export function avisoSuportado() {
  return (
    typeof navigator !== 'undefined'
    && typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && typeof Notification !== 'undefined'
  );
}

function mensagemDeErro(error) {
  return String(error?.message || error || '');
}

function semMigracao(error) {
  return /could not find the function|schema cache|does not exist|function .* not found/i.test(
    mensagemDeErro(error),
  );
}

/** Configuração pública do servidor (chave VAPID + se o push está ligado). */
export async function configuracaoAviso() {
  if (!supabaseConfigurado) throw new Error('O aviso não está disponível neste servidor.');
  const { data, error } = await query((sb) => sb.rpc('rpc_aviso_config'));
  if (error) {
    if (semMigracao(error)) throw new Error('O aviso ainda não foi ativado no servidor.');
    throw new Error('Não foi possível consultar o aviso agora.');
  }
  const r = Array.isArray(data) ? data[0] : data;
  return r || { publica: null, ativo: false };
}

/**
 * Estado do aviso neste aparelho para o código informado.
 * @param {string} [codigo]
 * @returns {Promise<{ativo:boolean, disponivel:boolean, motivo?:string,
 *   avisoEm?:string|null, diasRestantes?:number}>}
 */
export async function estadoAviso(codigo = getCodigoAcesso()?.codigo) {
  if (!avisoSuportado()) return { ativo: false, disponivel: false, motivo: 'sem_suporte' };
  if (!codigo) return { ativo: false, disponivel: false, motivo: 'sem_codigo' };
  if (!supabaseConfigurado) return { ativo: false, disponivel: false, motivo: 'sem_supabase' };
  if (!navigator.onLine) return { ativo: false, disponivel: true, motivo: 'offline' };

  const { data, error } = await query((sb) =>
    sb.rpc('rpc_aviso_estado', {
      p_codigo: codigo,
      p_device: getDeviceId(),
    }),
  );
  if (error) {
    if (semMigracao(error)) return { ativo: false, disponivel: false, motivo: 'sem_migracao' };
    return { ativo: false, disponivel: true, motivo: 'rede' };
  }
  const r = Array.isArray(data) ? data[0] : data;
  return {
    ativo: Boolean(r?.ativo),
    disponivel: true,
    avisoEm: r?.aviso_em || null,
    diasRestantes: Number(r?.dias_restantes) || 0,
  };
}

/**
 * Pede permissão, cria a inscrição de push e a liga ao perfil do código.
 * @param {string} [codigo]
 */
export async function ativarAviso(codigo = getCodigoAcesso()?.codigo) {
  if (!avisoSuportado()) {
    throw new Error('Este navegador não suporta notificações. No iPhone, instale o app na tela inicial.');
  }
  if (!codigo) throw new Error('Abra o código de acesso primeiro.');
  if (!navigator.onLine) throw new Error('Sem conexão. Conecte-se à internet para ativar o aviso.');

  // O pedido de permissão precisa acontecer no gesto da pessoa: por isso é a
  // PRIMEIRA chamada assíncrona do clique (antes de qualquer consulta à rede).
  const permissao = await Notification.requestPermission();
  if (permissao !== 'granted') {
    throw new Error('Permissão de notificação negada. Libere as notificações do site nas configurações do navegador.');
  }

  const cfg = await configuracaoAviso();
  if (!cfg.ativo) throw new Error('O aviso por notificação ainda não está ligado no servidor.');
  if (!cfg.publica) throw new Error('A chave de notificação não está configurada no servidor.');

  let inscricao;
  try {
    const registro = await registroPronto();
    inscricao = await registro.pushManager.getSubscription();
    if (!inscricao) {
      inscricao = await registro.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlParaBytes(cfg.publica),
      });
    }
  } catch {
    throw new Error('Não foi possível ativar as notificações neste navegador. No iPhone, instale o app na tela inicial e tente de novo.');
  }

  const dados = inscricao.toJSON();
  const modelo = await modeloDoAparelho().catch(() => null);
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_aviso_inscrever', {
      p_codigo: codigo,
      p_device: getDeviceId(),
      p_endpoint: dados.endpoint,
      p_p256dh: dados.keys?.p256dh || '',
      p_auth: dados.keys?.auth || '',
      p_modelo: modelo,
      p_plataforma: plataformaDoAparelho(),
    }),
  );
  if (error) {
    if (semMigracao(error)) throw new Error('O aviso ainda não foi ativado no servidor.');
    throw new Error('Não foi possível salvar o aviso agora. Tente de novo.');
  }
  if (data !== true) throw new Error('O código não está mais válido. Abra o app novamente.');
  return true;
}

/** Desliga o aviso neste aparelho (remove a inscrição local e a do servidor). */
export async function desativarAviso(codigo = getCodigoAcesso()?.codigo) {
  if (!codigo) return false;
  if (!supabaseConfigurado) return false;

  // Remove primeiro no servidor: se a rede falhar, a inscrição local continua
  // e a pessoa pode tentar de novo sem ficar com um estado pela metade.
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_aviso_remover', {
      p_codigo: codigo,
      p_device: getDeviceId(),
    }),
  );
  if (error) {
    if (semMigracao(error)) throw new Error('O aviso ainda não foi ativado no servidor.');
    throw new Error('Não foi possível desligar o aviso agora. Tente de novo.');
  }

  try {
    if (avisoSuportado()) {
      const registro = await registroPronto();
      const inscricao = await registro.pushManager.getSubscription();
      if (inscricao) await inscricao.unsubscribe();
    }
  } catch {
    /* o servidor já removeu; a inscrição local some na próxima troca */
  }
  return data === true;
}
