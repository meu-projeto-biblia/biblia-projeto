/**
 * ============================================================================
 *  Gate.js — tela de “Acesso restrito” (aguardando aprovação do dono)
 *
 *  • A checagem roda a cada 5 s (e no toque, e quando a pessoa volta para o
 *    app) — assim que o dono libera, o app abre sozinho.
 *  • O pedido vale por 1 HORA. Ao completar 1h, o app para de consultar
 *    sozinho e mostra “Pedido expirado”; só um toque em “Pedir acesso
 *    novamente” cria outro pedido. Sem isso, o polling de 5 s recriaria o
 *    pedido logo depois da limpeza do servidor.
 *  • Aparelho **bloqueado** não tem botão nenhum (o site não abre para ele) e
 *    a checagem fica lenta (20 s), para entrar sozinho se for liberado.
 *  • O painel do dono abre pela URL /painel.
 * ============================================================================
 */
import { el, limpar } from '../utils/dom.js';
import { verificarAcesso } from '../services/gate.js';

const VALIDADE_PENDENTE_MS = 60 * 60 * 1000;

export function renderGate(container, { estado, onLiberado, onAbrirCodigo } = {}) {
  let atual = estado || { status: 'pendente' };
  let liberado = false;
  let expirado = false;
  let timer = null;
  let timerExpira = null;

  const titulo = el('h2', { class: 'gate__titulo' }, 'Acesso restrito');
  const aviso = el('p', { class: 'gate__aviso' });

  const botao = el('button', {
    class: 'btn btn--filled btn--full',
    type: 'button',
    onclick: async () => {
      botao.disabled = true;
      botao.textContent = expirado ? 'Pedindo…' : 'Verificando…';
      await checar({ manual: true });
      if (!liberado) {
        botao.disabled = false;
        atualizarEstado();
      }
    },
  }, 'Verificar');

  const botaoCodigo = el('button', {
    class: 'btn btn--outline btn--full gate__codigo',
    type: 'button',
    onclick: () => onAbrirCodigo?.(),
  }, 'Já tenho um código');

  const painel = el('div', { class: 'gate' },
    el('div', { class: 'gate__icone' }, '🔒'),
    titulo,
    aviso,
    botao,
    onAbrirCodigo ? botaoCodigo : null,
  );

  limpar(container).append(painel);

  const fimDoPedido = () => {
    const criado = Date.parse(atual?.criado_em || '');
    return Number.isFinite(criado) ? criado + VALIDADE_PENDENTE_MS : null;
  };

  const venceu = () => {
    const fim = fimDoPedido();
    return fim != null && Date.now() >= fim;
  };

  /**
   * Bloqueado = o site não abre para este aparelho: nada de botão (não há o que
   * pedir). A checagem continua em ritmo lento — se o dono liberar, entra só.
   */
  const atualizarEstado = () => {
    const bloqueado = atual?.status === 'bloqueado';
    const pendente = atual?.status === 'pendente';

    if (expirado && pendente) {
      titulo.textContent = 'Pedido expirado';
      aviso.textContent = 'O pedido anterior expirou após 1 hora. Toque em “Pedir acesso novamente” para voltar à fila.';
      botao.textContent = 'Pedir acesso novamente';
    } else {
      titulo.textContent = 'Acesso restrito';
      aviso.textContent = pendente
        ? 'Aguardando aprovação do dono. O pedido vale por 1 hora.'
        : bloqueado ? 'Este aparelho está bloqueado.' : '';
      botao.textContent = 'Verificar';
    }

    botao.hidden = bloqueado;
    botaoCodigo.hidden = bloqueado || !onAbrirCodigo;
  };

  const agendar = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => checar(), ms);
  };

  const marcarExpirado = () => {
    if (atual?.status !== 'pendente' || liberado) return;
    expirado = true;
    clearTimeout(timer);
    clearTimeout(timerExpira);
    atualizarEstado();
  };

  const agendarExpiracao = () => {
    clearTimeout(timerExpira);
    if (expirado || atual?.status !== 'pendente') return;
    const fim = fimDoPedido();
    if (fim == null) return;
    const restante = fim - Date.now();
    if (restante <= 0) {
      marcarExpirado();
      return;
    }
    timerExpira = setTimeout(marcarExpirado, restante);
  };

  async function checar({ manual = false } = {}) {
    if (liberado) return;
    // O polling nunca recria um pedido vencido: só o toque manual faz isso.
    if (!manual && expirado) return;
    if (!manual && venceu()) {
      marcarExpirado();
      return;
    }
    if (manual) expirado = false;

    const novo = await verificarAcesso().catch(() => atual);
    if (novo?.status === 'permitido' || novo?.status === 'sem-gate') {
      liberado = true;
      clearTimeout(timer);
      clearTimeout(timerExpira);
      onLiberado?.(novo);
      return;
    }

    atual = novo || atual;
    if (atual?.status === 'pendente' && venceu()) {
      // Servidor devolveu o mesmo pedido já vencido (ex.: relógio adiantado):
      // não deixa o polling renovar sozinho.
      expirado = true;
    }
    atualizarEstado();
    agendarExpiracao();
    if (!expirado) agendar(atual?.status === 'bloqueado' ? 20000 : 5000);
  }

  const aoVoltarParaApp = () => {
    if (document.visibilityState !== 'visible' || liberado) return;
    if (!expirado && venceu()) {
      marcarExpirado();
      return;
    }
    if (!expirado) checar();
  };
  document.addEventListener('visibilitychange', aoVoltarParaApp);

  atualizarEstado();
  agendarExpiracao();
  if (!expirado) agendar(atual?.status === 'bloqueado' ? 20000 : 5000);

  return {
    destruir: () => {
      clearTimeout(timer);
      clearTimeout(timerExpira);
      document.removeEventListener('visibilitychange', aoVoltarParaApp);
    },
  };
}
