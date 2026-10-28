/**
 * ============================================================================
 *  pullRefresh.js — “puxar para atualizar” (arrastar do topo para baixo)
 *
 *  O `overscroll-behavior-y: contain` desliga o pull-to-refresh nativo do
 *  navegador (e no app instalado ele nem existe) — este módulo devolve o gesto
 *  de forma controlada:
 *   • só ativa com a página no topo (scrollY <= 0);
 *   • o toque precisa começar na metade de cima da tela e o arrasto ser
 *     vertical para baixo (predominante — gestos horizontais são do swipe);
 *   • um indicador circular acompanha o dedo, gira com o progresso e vira
 *     spinner quando solta além do limite — aí a página recarrega.
 * ============================================================================
 */

const LIMITE = 110; // px puxados para disparar o recarregamento
const MAX_PUXADO = 190; // teto visual do indicador
const FRACAO_INICIO = 0.5; // o toque precisa começar na metade de cima da tela

export function ativarPullRefresh() {
  if (typeof window === 'undefined' || !('ontouchstart' in window)) return;

  const indicador = document.createElement('div');
  indicador.className = 'ptr';
  indicador.setAttribute('aria-hidden', 'true');
  const icone = document.createElement('span');
  icone.className = 'ptr__icone';
  icone.textContent = '↻';
  indicador.append(icone);
  document.body.append(indicador);

  let inicio = null;
  let puxado = 0;
  let ativo = false;

  const pintar = () => {
    const progresso = Math.min(1, puxado / LIMITE);
    indicador.dataset.ativo = String(ativo);
    indicador.dataset.pronto = String(puxado >= LIMITE);
    indicador.style.opacity = ativo ? '1' : '0';
    indicador.style.transform =
      `translate(-50%, ${puxado * 0.45}px) scale(${0.6 + progresso * 0.4}) rotate(${progresso * 280}deg)`;
  };

  const encerrar = () => {
    inicio = null;
    ativo = false;
    puxado = 0;
    pintar();
  };

  window.addEventListener('touchstart', (evento) => {
    if (window.scrollY > 0 || evento.touches.length > 1) return;
    if (document.querySelector('.bottom-sheet[data-aberto="true"]')) return; // gaveta aberta
    // Painel Edge aberto: o fundo é uma camada de gesto; não recarrega.
    if (document.body.classList.contains('edge-panel-aberto')) return;
    const toque = evento.touches[0];
    if (!toque || toque.clientY > window.innerHeight * FRACAO_INICIO) return;
    // O rail de fonte e o Painel Edge têm gestos próprios. Sem esta guarda, um
    // arrasto vertical neles disparava o “puxar para atualizar” e recarregava o
    // app no meio do ajuste.
    if (evento.target.closest?.(
      'button, a, input, textarea, select, .no-ptr, .font-rail, '
      + '.edge-trigger, .edge-panel, .edge-backdrop',
    )) return;
    inicio = { x: toque.clientX, y: toque.clientY };
  }, { passive: true });

  window.addEventListener('touchmove', (evento) => {
    if (!inicio) return;
    const toque = evento.touches[0];
    if (!toque) return;
    const dx = toque.clientX - inicio.x;
    const dy = toque.clientY - inicio.y;
    if (dy <= 0 || Math.abs(dx) > dy) {
      // virou rolagem para cima ou gesto horizontal (swipe de capítulo): devolve
      if (ativo) encerrar();
      else inicio = null;
      return;
    }
    if (!ativo && dy < 10) return; // atrito inicial do toque
    ativo = true;
    puxado = Math.min(MAX_PUXADO, dy);
    if (evento.cancelable) evento.preventDefault(); // segura seleção/rolagem nativa
    pintar();
  }, { passive: false });

  const soltar = () => {
    if (!inicio) return;
    const disparar = ativo && puxado >= LIMITE;
    encerrar();
    if (disparar) {
      indicador.dataset.disparando = 'true';
      indicador.style.opacity = '1';
      setTimeout(() => window.location.reload(), 140); // feedback antes de recarregar
    }
  };
  window.addEventListener('touchend', soltar, { passive: true });
  window.addEventListener('touchcancel', soltar, { passive: true });
}