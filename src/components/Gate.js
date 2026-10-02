/**
 * ============================================================================
 *  Gate.js — tela de “Acesso restrito” (aguardando aprovação do dono)
 *
 *  Só o aviso e o botão “Verificar”: a checagem roda a cada 5 s (e no toque, e
 *  quando a pessoa volta para o app) — assim que o dono libera, o app abre
 *  sozinho. Aparelho **bloqueado** não tem botão nenhum (o site não abre para
 *  ele) e a checagem fica lenta (20 s), para entrar sozinho se for liberado.
 *
 *  A portaria identifica o APARELHO (UUID salvo no navegador) — o IP é só
 *  informativo no painel desde a migration 11
 *  (`20260929_11_portaria_por_aparelho`), justamente para que um segundo
 *  aparelho na mesma rede não entre sem aprovação. Por isso uma **aba anônima**
 *  (sem LocalStorage) aparece como aparelho novo. Para o dono há o atalho
 *  “abrir o painel” — o painel não passa pela portaria.
 *
 *  ⚠️ Esta explicação é para quem MEXE no código: o dono pediu que a tela NÃO
 *  mostre aviso nenhum sobre IP/aba anônima — a tela fica só com o 🔒, o título,
 *  “Verificar” e o atalho do painel (item 81 do README).
 * ============================================================================
 */
import { el, limpar } from '../utils/dom.js';
import { verificarAcesso } from '../services/gate.js';

export function renderGate(container, { estado, onLiberado, onPainel } = {}) {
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
    // Saída para o DONO: o painel é uma rota independente e NÃO passa pela
    // portaria — é por aqui que ele aprova o aparelho, inclusive abrindo de uma
    // aba anônima (que, para a portaria, é um aparelho novo).
    typeof onPainel === 'function'
      ? el('button', {
        class: 'btn btn--tonal btn--full',
        type: 'button',
        style: { marginTop: '10px' },
        onclick: () => onPainel(),
      }, 'Sou o dono — abrir o painel')
      : null,
  );

  limpar(container).append(painel);

  /**
   * Bloqueado = o site não abre para este aparelho: nada de botão (não há o que
   * pedir). A checagem continua em ritmo lento — se o dono liberar, entra só.
   */
  const atualizarEstado = () => {
    botao.hidden = atual?.status === 'bloqueado';
  };
  atualizarEstado();

  let timer = null;
  const agendar = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => checar(), ms);
  };

  async function checar() {
    const novo = await verificarAcesso().catch(() => atual);
    if (novo?.status === 'permitido' || novo?.status === 'sem-gate') {
      liberado = true;
      clearTimeout(timer);
      onLiberado?.(novo);
      return;
    }
    atual = novo || atual;
    atualizarEstado();
    agendar(atual?.status === 'bloqueado' ? 20000 : 5000);
  }

  const aoVoltarParaApp = () => {
    if (document.visibilityState === 'visible') checar();
  };
  document.addEventListener('visibilitychange', aoVoltarParaApp);

  agendar(5000);
  return {
    destruir: () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', aoVoltarParaApp);
    },
  };
}
