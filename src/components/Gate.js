/**
 * ============================================================================
 *  Gate.js — tela de “Acesso restrito” (aguardando aprovação do dono)
 *
 *  Mostra o modelo do aparelho + IP registrados, verifica a liberação a cada
 *  15 s e, quando o dono aprovar no painel, entra no app sozinho.
 * ============================================================================
 */
import { el, limpar } from '../utils/dom.js';
import { verificarAcesso, modeloDoAparelho } from '../services/gate.js';

export function renderGate(container, { estado, onLiberado, onPainel } = {}) {
  let atual = estado || { status: 'pendente' };
  const status = el('p', { class: 'gate__status' });
  const info = el('div', { class: 'gate__info' });

  const pintarStatus = () => {
    status.textContent = atual.status === 'bloqueado'
      ? '⛔ Este aparelho está bloqueado.'
      : '⏳ Aguardando liberação…';
    limpar(info).append(
      el('span', { class: 'gate__tag' }, `📱 ${atual.modelo || modeloDoAparelho()}`),
      atual.ip ? el('span', { class: 'gate__tag' }, `🌐 ${atual.ip}`) : null,
    );
  };

  const botaoVerificar = el('button', {
    class: 'btn btn--tonal btn--full',
    type: 'button',
    onclick: async () => {
      botaoVerificar.disabled = true;
      botaoVerificar.textContent = 'Verificando…';
      await checar();
      botaoVerificar.disabled = false;
      botaoVerificar.textContent = 'Verificar novamente';
    },
  }, 'Verificar novamente');

  const painel = el('div', { class: 'gate' },
    el('div', { class: 'gate__icone' }, '🔒'),
    el('h2', { class: 'gate__titulo' }, 'Acesso restrito'),
    el('p', { class: 'gate__texto' },
      'Este aplicativo é de uso privado. O aparelho já foi registrado — a liberação é feita pelo administrador.'),
    status,
    info,
    botaoVerificar,
    el('button', {
      class: 'gate__admin',
      type: 'button',
      onclick: () => onPainel?.(),
    }, 'Sou o administrador'),
  );

  limpar(container).append(painel);
  pintarStatus();

  let timer = null;
  async function checar() {
    const novo = await verificarAcesso().catch(() => atual);
    if (novo?.status === 'permitido' || novo?.status === 'sem-gate') {
      clearInterval(timer);
      onLiberado?.(novo);
      return;
    }
    atual = novo || atual;
    pintarStatus();
  }

  timer = setInterval(checar, 15000);
  return { destruir: () => clearInterval(timer) };
}