/**
 * ============================================================================
 *  Gate.js — tela de “Acesso restrito” (aguardando aprovação do dono)
 *
 *  Só o aviso e o botão “Solicitar acesso”: cada toque — e uma verificação
 *  automática a cada 15 s — checa se o dono liberou; quando libera, o app
 *  entra sozinho. O painel do dono abre pela URL /painel.
 * ============================================================================
 */
import { el, limpar } from '../utils/dom.js';
import { verificarAcesso } from '../services/gate.js';

export function renderGate(container, { estado, onLiberado } = {}) {
  let atual = estado || { status: 'pendente' };
  let liberado = false;

  const botao = el('button', {
    class: 'btn btn--filled btn--full',
    type: 'button',
    onclick: async () => {
      botao.disabled = true;
      botao.textContent = 'Solicitando…';
      await checar();
      if (!liberado) {
        botao.disabled = false;
        botao.textContent = 'Solicitar acesso';
      }
    },
  }, 'Solicitar acesso');

  const painel = el('div', { class: 'gate' },
    el('div', { class: 'gate__icone' }, '🔒'),
    el('h2', { class: 'gate__titulo' }, 'Acesso restrito'),
    botao,
  );

  limpar(container).append(painel);

  let timer = null;
  async function checar() {
    const novo = await verificarAcesso().catch(() => atual);
    if (novo?.status === 'permitido' || novo?.status === 'sem-gate') {
      liberado = true;
      clearInterval(timer);
      onLiberado?.(novo);
      return;
    }
    atual = novo || atual;
  }

  timer = setInterval(checar, 15000);
  return { destruir: () => clearInterval(timer) };
}
