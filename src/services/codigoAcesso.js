/**
 * ============================================================================
 *  codigoAcesso.js — código único por aparelho (credencial de recuperação)
 *
 *  • Depois que a portaria libera o aparelho, o app pede ao servidor um código
 *    curto (ex.: “K7M4P-9QXR2”) e o guarda no LocalStorage.
 *  • “Ver código” no cabeçalho mostra esse código; “Inserir um já existente”
 *    troca este aparelho para o user_id daquele código e restaura os dados
 *    sincronizados (favoritos, Palavras e progresso).
 *  • O servidor guarda só o hash. Cada PERFIL tem UM código imutável. Depois
 *    de 3 meses sem nenhum acesso, o perfil inteiro é apagado (código,
 *    progresso, favoritos e Palavras), com aviso opcional por Web Push antes.
 *    Aparelho bloqueado não é liberado.
 * ============================================================================
 */
import { supabaseConfigurado, query } from './supabaseClient.js';
import {
  getUserId,
  getDeviceId,
  getCodigoAcesso,
  setCodigoAcesso,
  limparCodigoAcesso,
  limparPosicoesDeLeitura,
  normalizarCodigoAcesso,
  formatarCodigoAcesso,
} from '../utils/device.js';
import { modeloDoAparelho, localizacaoAproximada, lembrarAcessoPermitido } from './gate.js';
import { limparDadosDaIdentidade } from './localDb.js';
import { desativarAviso } from './avisos.js';

const INTERVALO_VALIDACAO = 5 * 60 * 1000;
let ultimaValidacao = 0;
let criacaoEmAndamento = null;
let validacaoEmAndamento = null;
let dadosDoAparelho = null;

/** Modelo/localização ficam em cache durante a sessão (não atrasa cada RPC). */
function informacoesDoAparelho() {
  if (!dadosDoAparelho) {
    dadosDoAparelho = Promise.all([
      modeloDoAparelho().catch(() => null),
      localizacaoAproximada().catch(() => null),
    ]).then(([modelo, local]) => ({ modelo, local }));
  }
  return dadosDoAparelho;
}

function erroDeRede(error) {
  const mensagem = String(error?.message || error || '');
  if (/could not find the function|schema cache|does not exist|function .* not found/i.test(mensagem)) {
    return { ok: false, motivo: 'sem_migracao', mensagem };
  }
  return { ok: false, motivo: 'rede', mensagem };
}

/** Mensagens curtas para a interface (sem jargão de banco). */
export function mensagemDoCodigo(motivo) {
  switch (motivo) {
    case 'invalido':
      return 'Código não encontrado. Confira as letras e tente de novo.';
    case 'expirado':
      return 'Este perfil ficou 3 meses sem acesso. O código antigo não vale mais.';
    case 'codigo_existente':
      return 'Este perfil já tem um código único. Use o código que você guardou; ele não muda.';
    case 'bloqueado':
      return 'Este aparelho está bloqueado no painel. O código não libera aparelho bloqueado.';
    case 'sem_acesso':
      return 'Libere este aparelho na portaria antes de gerar o código.';
    case 'offline':
      return 'Sem conexão. Conecte-se à internet para usar o código.';
    case 'sem_supabase':
      return 'O código de acesso não está disponível neste servidor.';
    case 'sem_migracao':
      return 'O recurso de código ainda não foi ativado no servidor.';
    case 'rede':
      return 'Não foi possível falar com o servidor agora. Tente de novo.';
    default:
      return 'Não foi possível concluir agora. Tente de novo.';
  }
}

/** Cria um código novo para o perfil DESTE aparelho (se ainda não houver). */
export function criarCodigoAcesso({ forcar = false } = {}) {
  const atual = getCodigoAcesso();
  if (atual && !forcar) return Promise.resolve({ ok: true, ...atual, existente: true });
  if (!supabaseConfigurado) return Promise.resolve({ ok: false, motivo: 'sem_supabase' });
  if (!navigator.onLine) return Promise.resolve({ ok: false, motivo: 'offline' });
  if (criacaoEmAndamento) return criacaoEmAndamento;

  criacaoEmAndamento = (async () => {
    const { modelo } = await informacoesDoAparelho();
    const { data, error } = await query((sb) =>
      sb.rpc('rpc_codigo_criar', {
        p_device: getDeviceId(),
        p_user_id: getUserId(),
        p_modelo: modelo,
      }),
    );
    if (error) return erroDeRede(error);

    const info = Array.isArray(data) ? data[0] : data;
    if (!info?.ok || !info?.codigo) {
      return { ok: false, motivo: info?.motivo || 'erro' };
    }

    const salvo = setCodigoAcesso({
      codigo: info.codigo,
      user_id: getUserId(),
      criado_em: info.criado_em || null,
      ultimo_acesso: info.ultimo_acesso || null,
    });
    if (!salvo) return { ok: false, motivo: 'erro' };
    return { ok: true, ...salvo };
  })().finally(() => {
    criacaoEmAndamento = null;
  });
  return criacaoEmAndamento;
}

/** Garante que o aparelho tem um código visível (cria se faltar). */
export function garantirCodigoAcesso() {
  const atual = getCodigoAcesso();
  if (atual) return Promise.resolve({ ok: true, ...atual, existente: true });
  return criarCodigoAcesso();
}

/**
 * Renova o último acesso do código salvo e revalida se ele ainda vale.
 * É chamado ao abrir o app e quando ele volta ao primeiro plano.
 * @param {{ forcar?: boolean }} opcoes
 */
export function validarCodigoAcesso({ forcar = false } = {}) {
  const atual = getCodigoAcesso();
  if (!atual) return Promise.resolve({ ok: false, motivo: 'sem_codigo' });
  if (!supabaseConfigurado) return Promise.resolve({ ok: false, motivo: 'sem_supabase' });
  if (!navigator.onLine) return Promise.resolve({ ok: false, motivo: 'offline', codigo: atual.codigo });

  // O app pode voltar ao primeiro plano várias vezes em pouco tempo: não gasta
  // uma RPC a cada troca de aba. Na abertura, `forcar` garante a renovação.
  if (!forcar && ultimaValidacao && Date.now() - ultimaValidacao < INTERVALO_VALIDACAO) {
    return Promise.resolve({ ok: true, ...atual, cache: true });
  }
  if (validacaoEmAndamento) return validacaoEmAndamento;

  validacaoEmAndamento = (async () => {
    const { modelo, local } = await informacoesDoAparelho();
    const { data, error } = await query((sb) =>
      sb.rpc('rpc_codigo_usar', {
        p_codigo: atual.codigo,
        p_device: getDeviceId(),
        p_modelo: modelo,
        p_user_agent: (navigator.userAgent || '').slice(0, 300),
        p_local: local,
      }),
    );
    if (error) return { ...erroDeRede(error), codigo: atual.codigo };

    const info = Array.isArray(data) ? data[0] : data;
    if (!info?.ok) {
      const motivo = info?.motivo || 'invalido';
      // Só apaga o código local quando o servidor confirma que ele não vale
      // mais. Falha de rede acima NÃO apaga nada.
      if (motivo === 'invalido' || motivo === 'expirado') limparCodigoAcesso();
      return { ok: false, motivo, codigo: atual.codigo };
    }

    const salvo = setCodigoAcesso({
      ...atual,
      user_id: info.user_id || atual.user_id,
      criado_em: info.criado_em || atual.criado_em || null,
      ultimo_acesso: info.ultimo_acesso || new Date().toISOString(),
    });
    if (!salvo) return { ok: false, motivo: 'erro', codigo: atual.codigo };

    lembrarAcessoPermitido({ modelo, local });
    ultimaValidacao = Date.now();
    return { ok: true, ...salvo, trocou: salvo.user_id !== atual.user_id };
  })().finally(() => {
    validacaoEmAndamento = null;
  });
  return validacaoEmAndamento;
}

/**
 * Entra com um código existente: valida no servidor, libera este aparelho na
 * portaria e troca o perfil local. Se o perfil for outro, limpa favoritos,
 * Palavras e progresso antigos antes de baixar os dados do código.
 *
 * @param {string} codigo
 * @returns {Promise<{ok:boolean, motivo?:string, codigo?:string, user_id?:string,
 *   trocou?:boolean}>}
 */
export async function usarCodigoAcesso(codigo) {
  const codigoAnterior = getCodigoAcesso()?.codigo || null;
  const formatado = formatarCodigoAcesso(codigo);
  const limpo = normalizarCodigoAcesso(codigo);
  if (limpo.length !== 10) return { ok: false, motivo: 'invalido' };
  if (!supabaseConfigurado) return { ok: false, motivo: 'sem_supabase' };
  if (!navigator.onLine) return { ok: false, motivo: 'offline' };

  const { modelo, local } = await informacoesDoAparelho();
  const { data, error } = await query((sb) =>
    sb.rpc('rpc_codigo_usar', {
      p_codigo: formatado,
      p_device: getDeviceId(),
      p_modelo: modelo,
      p_user_agent: (navigator.userAgent || '').slice(0, 300),
      p_local: local,
    }),
  );
  if (error) return erroDeRede(error);

  const info = Array.isArray(data) ? data[0] : data;
  if (!info?.ok) return { ok: false, motivo: info?.motivo || 'invalido' };

  const anterior = getUserId();
  const novo = String(info.user_id || '');
  if (!novo) return { ok: false, motivo: 'erro' };
  const trocou = novo !== anterior;

  // O código novo é gravado ANTES da limpeza: qualquer sincronização que já
  // estava na rede passa a ver outro `user_id` e não grava dados do perfil
  // antigo no banco local (ver `getUserId() !== userId` em bibliaService).
  const salvo = setCodigoAcesso({
    codigo: formatado,
    user_id: novo,
    criado_em: info.criado_em || null,
    ultimo_acesso: info.ultimo_acesso || new Date().toISOString(),
  });
  if (!salvo) return { ok: false, motivo: 'erro' };

  if (trocou) {
    // A inscrição de aviso também é do perfil antigo: não deixe o aparelho
    // receber alertas de uma conta que não está mais aberta aqui.
    if (codigoAnterior) await desativarAviso(codigoAnterior).catch(() => null);

    // O progresso local é POR PERFIL. Misturar os dois faria favoritos e
    // capítulos do aparelho antigo aparecerem na conta recuperada.
    await limparDadosDaIdentidade().catch(() => null);
    limparPosicoesDeLeitura();
  }

  lembrarAcessoPermitido({ modelo, local });
  ultimaValidacao = Date.now();
  return { ok: true, ...salvo, trocou };
}
