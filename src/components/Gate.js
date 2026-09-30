/**
 * ============================================================================
 *  Gate.js — tela de “Acesso restrito” (aguardando aprovação do dono)
 *
 *  Só o aviso e o botão “Verificar”: a checagem roda a cada 5 s (e no toque, e
 *  quando a pessoa volta para o app) — assim que o dono libera, o app abre
 *  sozinho. O painel do dono abre pela URL /painel.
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
      botao.textContent = 'Verificando…';
      await checar();
      if (!liberado) {
        botao.disabled = false;
        botao.textContent = 'Verificar';
      }
    },
  }, 'Verificar');

  const painel = el('div', { class: 'gate' },
    el('div', { class: 'gate__icone' }, '🔒'),
    el('h2', { class: 'gate__titulo' }, 'Acesso restrito'),
    botao,
  );

  limpar(container).append(painel);

  // O app abre SOZINHO assim que o dono aprova: checagem a cada 5 s e mais uma
  // na hora — quando a pessoa volta para o app e quando toca em “Verificar”.
  const INTERVALO = 5000;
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

  const aoVoltarParaApp = () => {
    if (document.visibilityState === 'visible') checar();
  };
  document.addEventListener('visibilitychange', aoVoltarParaApp);

  timer = setInterval(checar, INTERVALO);
  return {
    destruir: () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', aoVoltarParaApp);
    },
  };
}
