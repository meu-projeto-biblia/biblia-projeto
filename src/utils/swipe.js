/**
 * ============================================================================
 *  swipe.js — gestos de toque com threshold de ÂNGULO (Etapa 5.3)
 *
 *  Requisitos atendidos:
 *   • o swipe só é acionado quando o movimento horizontal é claro;
 *   • rolagens verticais são ignoradas (não trocam de capítulo);
 *   • calculamos o ÂNGULO do vetor de movimento e usamos tolerância de 30°
 *     em relação ao eixo X, além de distância mínima e velocidade máxima;
 *   • a decisão é comunicada à UI para o `transform: translateX` de follow-up.
 * ============================================================================
 */

export const PADRAO = {
  distanciaMinima: 55, // px de deslocamento horizontal para valer
  distanciaMaximaVertical: 80, // px de desvio vertical tolerado
  anguloMaximoGraus: 30, // ângulo máximo em relação ao eixo horizontal
  tempoMaximoMs: 700, // gesto lento demais = rolagem, não swipe
  larguraFollowUp: 0.35, // quanto o conteúdo acompanha o dedo (feedback visual)
};

/** Ângulo (graus) do vetor em relação ao eixo X. */
export function calcularAngulo(dx, dy) {
  return (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
}

/** Analisa o gesto e diz se é um swipe horizontal confiável. */
export function analisarGesto(inicio, fim, opcoes = {}) {
  const cfg = { ...PADRAO, ...opcoes };
  const dx = fim.x - inicio.x;
  const dy = fim.y - inicio.y;
  const dt = Math.max(1, fim.t - inicio.t);
  const angulo = calcularAngulo(dx, dy);
  const distancia = Math.hypot(dx, dy);

  const motivos = [];
  if (Math.abs(dx) < cfg.distanciaMinima) motivos.push('deslocamento horizontal insuficiente');
  if (Math.abs(dy) > cfg.distanciaMaximaVertical) motivos.push('desvio vertical excessivo');
  if (angulo > cfg.anguloMaximoGraus) motivos.push(`ângulo ${angulo.toFixed(0)}° > ${cfg.anguloMaximoGraus}°`);
  if (dt > cfg.tempoMaximoMs) motivos.push(`gesto lento (${dt} ms)`);

  const valido = motivos.length === 0;
  // direção: -1 = arrastou para a esquerda (próximo), +1 = direita (anterior)
  const direcao = dx < 0 ? -1 : 1;

  return {
    valido,
    direcao,
    dx,
    dy,
    dt,
    angulo,
    distancia,
    velocidade: Math.abs(dx) / dt, // px/ms
    motivos,
    // 0..1 → usado para o transform: translateX em tempo real
    followUp: valido ? Math.min(1, Math.abs(dx) / 160) : 0,
  };
}

/**
 * Liga os ouvintes de toque a um elemento.
 *
 * @param {HTMLElement} el
 * @param {{
 *   onEsquerda?: Function,  // arrastou para a esquerda → próximo capítulo
 *   onDireita?: Function,   // arrastou para a direita → capítulo anterior
 *   onMover?: Function,     // (info) → feedback visual (translateX)
 *   onCancelar?: Function,  // gesto invalidado (rolagem vertical)
 *   opcoes?: object
 * }} handlers
 * @returns {() => void} função de limpeza
 */
export function anexarSwipe(el, { onEsquerda, onDireita, onMover, onCancelar, opcoes = {} } = {}) {
  if (!el) return () => {};
  const cfg = { ...PADRAO, ...opcoes };
  let inicio = null;
  let bloqueado = false;

  const alvo = (event) => {
    const t = event.changedTouches?.[0] || event.touches?.[0];
    return t ? { x: t.clientX, y: t.clientY, t: performance.now() } : null;
  };

  const aoIniciar = (event) => {
    // Ignora gestos que começam em controles ou em elemento selecionado.
    if (event.target.closest?.('button, a, input, textarea, select, .no-swipe')) {
      bloqueado = true;
      return;
    }
    bloqueado = false;
    inicio = alvo(event);
  };

  const aoMover = (event) => {
    if (bloqueado || !inicio) return;
    const atual = alvo(event);
    if (!atual) return;
    const info = analisarGesto(inicio, atual, cfg);
    onMover?.({ ...info, fase: 'mover' });
    // Vertical claro → cancela o swipe e deixa a página rolar normalmente.
    if (Math.abs(info.dy) > cfg.distanciaMaximaVertical && Math.abs(info.dy) > Math.abs(info.dx)) {
      bloqueado = true;
      onCancelar?.({ ...info, fase: 'cancelar' });
    }
  };

  const aoTerminar = (event) => {
    if (bloqueado || !inicio) {
      inicio = null;
      return;
    }
    const fim = alvo(event) || inicio;
    const info = analisarGesto(inicio, fim, cfg);
    inicio = null;

    if (!info.valido) {
      onCancelar?.({ ...info, fase: 'invalido' });
      return;
    }
    if (info.direcao === -1) onEsquerda?.({ ...info, fase: 'swipe' });
    else onDireita?.({ ...info, fase: 'swipe' });
  };

  const aoCancelarNativo = () => {
    inicio = null;
    bloqueado = false;
    onCancelar?.({ fase: 'cancelado' });
  };

  el.addEventListener('touchstart', aoIniciar, { passive: true });
  el.addEventListener('touchmove', aoMover, { passive: true });
  el.addEventListener('touchend', aoTerminar, { passive: true });
  el.addEventListener('touchcancel', aoCancelarNativo, { passive: true });

  return () => {
    el.removeEventListener('touchstart', aoIniciar);
    el.removeEventListener('touchmove', aoMover);
    el.removeEventListener('touchend', aoTerminar);
    el.removeEventListener('touchcancel', aoCancelarNativo);
  };
}
