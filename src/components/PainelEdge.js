/**
 * ============================================================================
 *  PainelEdge.js — barra lateral de ações do app (substitui o cabeçalho)
 *
 *  • Abre pela alça fixa (toque curto ou puxão para a esquerda); fecha pelo ✕,
 *    pelo fundo, por Esc, pelo “voltar” do sistema ou por um puxão para a
 *    direita no topo do painel (UMA camada no histórico).
 *  • Visual compacto: só quadrados com ícones, sem título, textos ou rodapé.
 *  • Segurar uma ação e arrastar reorganiza a grade. A ordem fica salva em
 *    `biblia.prefs.edgeOrdem`; toque curto continua executando a ação.
 *  • A barra de fonte (A+/A−) continua separada, na borda direita.
 *
 *  Sem framework: DOM + pointer events + preferências do aparelho.
 * ============================================================================
 */
import { getPrefs, setPref } from '../utils/device.js';
import { toast } from '../utils/dom.js';

const PREF_ORDEM = 'edgeOrdem';
const ORDEM_PADRAO = ['tema', 'baixar', 'favoritos', 'palavras', 'capitulos', 'tema-leitura', 'codigo'];
const TOQUE_LONGO_MS = 420; // segurar sem mover = entra no modo “reordenar”
const TOLERANCIA_MOVIMENTO = 8; // px: antes disso o toque ainda é toque

/**
 * @param {{
 *   voltarNoHistorico?: Function,
 * }} opcoes
 *   `voltarNoHistorico` é o caminho seguro do main.js: ele recusa a volta
 *   quando a trilha já acabou (no Android, um history.back() ali fecharia o
 *   app). Sem ele, o painel fecha direto.
 */
export function criarPainelEdge({ voltarNoHistorico } = {}) {
  const painel = document.getElementById('edge-panel');
  const backdrop = document.getElementById('edge-backdrop');
  const trigger = document.getElementById('edge-trigger');
  const btnFechar = document.getElementById('edge-close');
  const lista = document.getElementById('edge-actions');

  // Ambiente sem a marcação (testes/SSR): devolve a mesma API sem quebrar.
  if (!painel || !backdrop || !trigger || !lista) {
    return {
      abrir: () => false,
      fechar: () => false,
      fecharPeloSistema: () => false,
      estaAberto: () => false,
      definirDisponivel: () => {},
      atualizarContexto: () => {},
      atualizarContagem: () => {},
      aplicarOrdem: () => {},
    };
  }

  let aberto = false;
  let disponivel = true;
  let entradaNoHistorico = false;
  let fechando = false;
  let fecharPendente = null;
  let timerFechamento = null;
  let timerFoco = null;
  let focoAnterior = null;
  let gestoAtivo = null;

  // O gesto da alça/painel pode terminar gerando um clique residual. Este
  // bloqueio único evita que ele abra/fecha o painel sem querer.
  const suprimirClique = (clique) => {
    clique.preventDefault();
    clique.stopPropagation();
  };
  const bloquearProximoClique = () => {
    document.addEventListener('click', suprimirClique, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', suprimirClique, true), 250);
  };

  const acoes = () => [...lista.querySelectorAll('.edge-action[data-acao]')];

  /** Ordem salva no aparelho; tolera lixo/versões antigas. */
  function lerOrdemSalva() {
    const salva = getPrefs()?.[PREF_ORDEM];
    return Array.isArray(salva) ? salva.filter((chave) => typeof chave === 'string') : [];
  }

  /**
   * Aplica a ordem pessoal. Ações novas (sem chave salva) ficam no fim, na
   * ordem de fábrica — assim uma atualização do app nunca “esconde” um botão.
   */
  function aplicarOrdem() {
    const salva = lerOrdemSalva();
    const posicao = new Map(salva.map((chave, indice) => [chave, indice]));
    const posicaoDe = (botao) =>
      posicao.has(botao.dataset.acao) ? posicao.get(botao.dataset.acao) : Infinity;
    const botoes = acoes();
    botoes.sort((a, b) => {
      const pa = posicaoDe(a);
      const pb = posicaoDe(b);
      if (pa === pb) return 0; // sort estável: preserva a ordem de fábrica
      return pa < pb ? -1 : 1;
    });
    botoes.forEach((botao) => lista.append(botao));
    atualizarContagem();
  }

  /** Grava só as chaves das ações; nenhum dado pessoal vai para o armazenamento. */
  function salvarOrdem() {
    const ordem = acoes().map((botao) => botao.dataset.acao).filter(Boolean);
    try {
      setPref(PREF_ORDEM, ordem);
    } catch {
      // modo privado/sem espaço: a ordem vale só nesta sessão
    }
  }

  // O painel compacto não exibe contador nem título de contexto. Mantemos as
  // funções como no-op para a API continuar compatível com o main.js.
  function atualizarContagem() {}
  function atualizarContexto() {}

  function focarPrimeiro() {
    const alvo = painel.querySelector('#edge-close') || painel;
    try { alvo.focus({ preventScroll: true }); } catch { alvo.focus?.(); }
  }

  function esconder() {
    if (aberto) return;
    painel.hidden = true;
    backdrop.hidden = true;
    painel.dataset.aberto = 'false';
    backdrop.dataset.aberto = 'false';
  }

  function abrir() {
    if (!disponivel || aberto || fechando) return false;
    focoAnterior = document.activeElement;
    aplicarOrdem();

    painel.hidden = false;
    backdrop.hidden = false;
    aberto = true;
    document.documentElement.classList.add('edge-panel-aberto');
    document.body.classList.add('edge-panel-aberto');
    trigger.setAttribute('aria-expanded', 'true');

    requestAnimationFrame(() => {
      if (!aberto) return;
      backdrop.dataset.aberto = 'true';
      painel.dataset.aberto = 'true';
    });

    clearTimeout(timerFoco);
    timerFoco = setTimeout(() => {
      if (aberto) focarPrimeiro();
    }, 80);

    // Uma entrada própria no histórico: o “voltar” do sistema fecha SÓ o
    // painel e mantém a pessoa na tela em que ela estava.
    try {
      const url = location.hash || `${location.pathname}${location.search}` || '#/';
      history.pushState({ biblia: 'edge' }, '', url);
      entradaNoHistorico = true;
    } catch {
      entradaNoHistorico = false;
    }
    return true;
  }

  function concluirFechamento() {
    if (!aberto) return;
    const depois = fecharPendente;
    fecharPendente = null;
    aberto = false;
    fechando = false;
    entradaNoHistorico = false;
    clearTimeout(timerFoco);
    clearTimeout(timerFechamento);
    gestoAtivo?.cancelar?.();
    gestoAtivo = null;

    document.documentElement.classList.remove('edge-panel-aberto');
    document.body.classList.remove('edge-panel-aberto');
    trigger.setAttribute('aria-expanded', 'false');
    painel.dataset.aberto = 'false';
    backdrop.dataset.aberto = 'false';
    setTimeout(esconder, 260);

    if (focoAnterior?.isConnected) {
      try { focoAnterior.focus({ preventScroll: true }); } catch { /* segue */ }
    }
    focoAnterior = null;
    if (typeof depois === 'function') depois();
  }

  /**
   * Fecha o painel. Quando há entrada no histórico, pede UMA volta e deixa o
   * popstate concluir (mesmo desenho seguro da gaveta/sumário).
   */
  function fechar({
    viaSistema = false,
    semVoltarNoHistorico = false,
    depois = null,
    imediato = false,
  } = {}) {
    if (!aberto) {
      if (typeof depois === 'function') depois();
      return false;
    }
    if (fechando) {
      if (typeof depois === 'function') fecharPendente = depois;
      return true;
    }
    if (typeof depois === 'function') fecharPendente = depois;

    if (imediato || viaSistema || semVoltarNoHistorico || !entradaNoHistorico) {
      concluirFechamento();
      return true;
    }

    fechando = true;
    const pediu = typeof voltarNoHistorico === 'function'
      ? voltarNoHistorico({ aoAcabar: concluirFechamento })
      : false;
    if (!pediu) {
      concluirFechamento();
      return true;
    }

    // Rede de segurança: se o popstate não vier (ambiente estranho), o painel
    // não fica preso na tela. Se vier antes, este timer já não encontra nada.
    clearTimeout(timerFechamento);
    timerFechamento = setTimeout(() => {
      if (fechando) concluirFechamento();
    }, 700);
    return true;
  }

  /** Chamado pelo popstate: a entrada do painel já foi consumida pelo sistema. */
  function fecharPeloSistema() {
    if (!aberto) return false;
    concluirFechamento();
    return true;
  }

  function estaAberto() {
    return aberto;
  }

  function definirDisponivel(mostrar) {
    disponivel = Boolean(mostrar);
    trigger.hidden = !disponivel;
    if (!disponivel) {
      if (aberto) fechar({ imediato: true, semVoltarNoHistorico: true });
      painel.hidden = true;
      backdrop.hidden = true;
    }
  }

  // --------------------------------------------------------- reordenar ações
  /**
   * Toque longo → um clone flutuante segue o dedo, o botão original vira um
   * “encaixe” e troca de posição ao cruzar outro. Soltar salva a ordem.
   * Toque curto continua executando a ação normal.
   */
  function prepararToqueLongo(evento, botao) {
    if (!aberto || evento.button !== 0 || evento.isPrimary === false) return;
    if (evento.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;

    const inicioX = evento.clientX;
    const inicioY = evento.clientY;
    const pointerId = evento.pointerId;
    const ordemInicial = acoes();
    let timer = null;
    let arrastando = false;
    let fantasma = null;
    let encaixe = null;
    let mudou = false;

    const bloquearRolagem = (ev) => {
      if (arrastando) ev.preventDefault();
    };
    const bloquearMenu = (ev) => ev.preventDefault();
    botao.addEventListener('contextmenu', bloquearMenu);

    const limpar = () => {
      clearTimeout(timer);
      timer = null;
      painel.dataset.reordenando = 'false';
      window.removeEventListener('pointermove', aoMover);
      window.removeEventListener('pointerup', aoSoltar);
      window.removeEventListener('pointercancel', aoCancelar);
      document.removeEventListener('touchmove', bloquearRolagem, { passive: false });
      botao.removeEventListener('contextmenu', bloquearMenu);
      try {
        if (botao.hasPointerCapture?.(pointerId)) botao.releasePointerCapture(pointerId);
      } catch {
        // o navegador já soltou o ponteiro
      }
      if (gestoAtivo?.cancelar === cancelar) gestoAtivo = null;
    };

    const finalizar = () => {
      arrastando = false;
      limpar();
      fantasma?.remove();
      fantasma = null;
      encaixe?.classList.remove('edge-action--encaixe');
      encaixe = null;
    };

    const aoMover = (ev) => {
      if (ev.pointerId !== pointerId) return;

      if (!arrastando) {
        // Antes do tempo: se mexeu, era rolagem/toque normal — desiste.
        if (Math.hypot(ev.clientX - inicioX, ev.clientY - inicioY) > TOLERANCIA_MOVIMENTO) {
          limpar();
        }
        return;
      }

      ev.preventDefault();
      if (fantasma) {
        const dx = ev.clientX - inicioX;
        const dy = ev.clientY - inicioY;
        fantasma.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.03)`;
      }

      const alvo = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.edge-action[data-acao]');
      if (!alvo || alvo === encaixe || !lista.contains(alvo)) return;

      const area = alvo.getBoundingClientRect();
      // A grade tem 3 colunas: na mesma linha manda o eixo X; entre linhas,
      // o eixo Y. Sem isso, arrastar na horizontal podia inserir no lugar
      // errado e deixar a grade “pulando”.
      const mesmaLinha = Math.abs(ev.clientY - (area.top + area.height / 2)) < area.height * 0.5;
      const depois = mesmaLinha
        ? ev.clientX > area.left + area.width / 2
        : ev.clientY > area.top + area.height / 2;

      // Já está no lugar? (evita reinsertar e marcar “mudou” à toa)
      if (depois && alvo.nextElementSibling === encaixe) return;
      if (!depois && alvo.previousElementSibling === encaixe) return;

      lista.insertBefore(encaixe, depois ? alvo.nextElementSibling : alvo);
      mudou = true;
    };

    const iniciarArrasto = () => {
      if (!aberto || !lista.isConnected || !botao.isConnected || gestoAtivo?.arrastando) {
        limpar();
        return;
      }
      const area = botao.getBoundingClientRect();
      if (!area.width || !area.height) {
        limpar();
        return;
      }

      arrastando = true;
      if (gestoAtivo) gestoAtivo.arrastando = true;
      painel.dataset.reordenando = 'true';
      encaixe = botao;
      encaixe.classList.add('edge-action--encaixe');

      fantasma = botao.cloneNode(true);
      fantasma.removeAttribute('id');
      fantasma.classList.add('edge-action--fantasma');
      fantasma.classList.remove('edge-action--encaixe');
      fantasma.setAttribute('aria-hidden', 'true');
      fantasma.tabIndex = -1;
      fantasma.style.width = `${area.width}px`;
      fantasma.style.height = `${area.height}px`;
      fantasma.style.left = `${area.left}px`;
      fantasma.style.top = `${area.top}px`;
      document.body.append(fantasma);

      try {
        botao.setPointerCapture(pointerId);
      } catch {
        // sem captura o gesto ainda acompanha pelos listeners do window
      }
      globalThis.navigator?.vibrate?.(12);
      toast('Arraste para reordenar · solte para salvar', 'info', 1500);
    };

    const bloquearClique = (clique) => {
      clique.preventDefault();
      clique.stopPropagation();
    };

    const aoSoltar = (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (!arrastando) {
        limpar();
        return;
      }
      finalizar();
      if (mudou && lista.isConnected) {
        salvarOrdem();
        toast('Ordem do Painel Edge salva', 'ok', 1700);
      }
      mudou = false;
      // O “soltar” também gera click: bloqueia para não executar a ação.
      document.addEventListener('click', bloquearClique, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', bloquearClique, true), 400);
    };

    const aoCancelar = (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (arrastando) {
        // O navegador tomou o gesto (rolagem): devolve a ordem de antes.
        if (lista.isConnected) ordemInicial.forEach((b) => lista.append(b));
      }
      finalizar();
    };

    const cancelar = () => {
      if (arrastando) {
        if (lista.isConnected) ordemInicial.forEach((b) => lista.append(b));
      }
      finalizar();
    };

    gestoAtivo = { arrastando: false, cancelar };
    timer = setTimeout(iniciarArrasto, TOQUE_LONGO_MS);
    window.addEventListener('pointermove', aoMover);
    window.addEventListener('pointerup', aoSoltar);
    window.addEventListener('pointercancel', aoCancelar);
    // Registrado JÁ no toque: o navegador sabe que pode cancelar a rolagem
    // quando o arrasto começar.
    document.addEventListener('touchmove', bloquearRolagem, { passive: false });
  }

  acoes().forEach((botao) => {
    botao.addEventListener('pointerdown', (evento) => prepararToqueLongo(evento, botao));
    // Acessibilidade: Alt + ↑/↓ também reorganiza sem precisar do gesto.
    botao.addEventListener('keydown', (evento) => {
      if (!evento.altKey || (evento.key !== 'ArrowUp' && evento.key !== 'ArrowDown')) return;
      const irmao = evento.key === 'ArrowUp' ? botao.previousElementSibling : botao.nextElementSibling;
      if (!irmao?.matches?.('.edge-action[data-acao]')) return;
      evento.preventDefault();
      if (evento.key === 'ArrowUp') lista.insertBefore(botao, irmao);
      else lista.insertBefore(irmao, botao);
      salvarOrdem();
      botao.focus({ preventScroll: true });
    });
  });

  // --------------------------------------------------------------- abertura
  // A alça é “cega”: puxar o dedo para a esquerda abre o painel. O toque curto
  // continua valendo (acessibilidade/teclado); o gesto só antecipa a abertura.
  let gestoAlca = null;

  trigger.addEventListener('pointerdown', (evento) => {
    if (aberto || evento.button !== 0 || evento.isPrimary === false || gestoAlca) return;
    gestoAlca = {
      id: evento.pointerId,
      x: evento.clientX,
      y: evento.clientY,
      moveu: false,
      abriu: false,
    };
    try { trigger.setPointerCapture(evento.pointerId); } catch { /* segue */ }
  });

  trigger.addEventListener('pointermove', (evento) => {
    if (!gestoAlca || evento.pointerId !== gestoAlca.id || gestoAlca.abriu) return;
    const dx = evento.clientX - gestoAlca.x;
    const dy = evento.clientY - gestoAlca.y;
    if (Math.hypot(dx, dy) > 8) gestoAlca.moveu = true;
    // Só abre em um puxão predominantemente horizontal, da direita para a
    // esquerda; um arrasto vertical acidental não deve abrir o painel.
    if (dx > -18 || Math.abs(dx) < Math.abs(dy)) return;
    if (!abrir()) return;
    gestoAlca.abriu = true;
    if (evento.cancelable) evento.preventDefault();
    bloquearProximoClique();
  });

  const terminarGestoAlca = (evento) => {
    if (!gestoAlca || evento.pointerId !== gestoAlca.id) return;
    const { moveu, abriu } = gestoAlca;
    gestoAlca = null;
    try { trigger.releasePointerCapture(evento.pointerId); } catch { /* segue */ }
    if (moveu && !abriu) bloquearProximoClique();
  };
  trigger.addEventListener('pointerup', terminarGestoAlca);
  trigger.addEventListener('pointercancel', terminarGestoAlca);

  trigger.addEventListener('click', () => {
    if (aberto) fechar();
    else abrir();
  });
  btnFechar?.addEventListener('click', () => fechar());
  backdrop.addEventListener('click', () => fechar());

  // --------------------------------------------------------------- fechamento
  // Puxar o topo do painel para a direita fecha. O gesto começa na pista de
  // arrasto, no topo ou no fundo do painel; nos quadrados ele é ignorado para
  // não roubar o toque nem o toque longo de reordenação.
  let gestoPainel = null;
  painel.addEventListener('pointerdown', (evento) => {
    if (!aberto || evento.button !== 0 || evento.isPrimary === false || gestoPainel) return;
    if (evento.target?.closest?.('button, input, textarea, select, [contenteditable="true"]')) return;
    if (painel.dataset.reordenando === 'true') return;
    gestoPainel = {
      id: evento.pointerId,
      x: evento.clientX,
      y: evento.clientY,
      moveu: false,
      fechou: false,
    };
    try { painel.setPointerCapture(evento.pointerId); } catch { /* segue */ }
  });

  painel.addEventListener('pointermove', (evento) => {
    if (!gestoPainel || evento.pointerId !== gestoPainel.id || gestoPainel.fechou) return;
    const dx = evento.clientX - gestoPainel.x;
    const dy = evento.clientY - gestoPainel.y;
    if (Math.hypot(dx, dy) > 8) gestoPainel.moveu = true;
    if (dx < 42 || Math.abs(dx) < Math.abs(dy)) return;
    if (!fechar()) return;
    gestoPainel.fechou = true;
    if (evento.cancelable) evento.preventDefault();
    bloquearProximoClique();
  });

  const terminarGestoPainel = (evento) => {
    if (!gestoPainel || evento.pointerId !== gestoPainel.id) return;
    const { moveu, fechou } = gestoPainel;
    gestoPainel = null;
    try { painel.releasePointerCapture(evento.pointerId); } catch { /* segue */ }
    if (moveu && !fechou) bloquearProximoClique();
  };
  painel.addEventListener('pointerup', terminarGestoPainel);
  painel.addEventListener('pointercancel', terminarGestoPainel);

  // Esc fecha; Tab fica dentro do painel enquanto ele está aberto.
  document.addEventListener('keydown', (evento) => {
    if (!aberto) return;
    if (evento.key === 'Escape') {
      evento.preventDefault();
      fechar();
      return;
    }
    if (evento.key !== 'Tab') return;
    const focaveis = [...painel.querySelectorAll(
      'button:not([hidden]):not(:disabled), [href], input:not([hidden]), textarea:not([hidden]), select:not([hidden]), [tabindex]:not([tabindex="-1"])',
    )].filter((elemento) => elemento.offsetParent !== null);
    if (!focaveis.length) return;
    const primeiro = focaveis[0];
    const ultimo = focaveis[focaveis.length - 1];
    if (evento.shiftKey && document.activeElement === primeiro) {
      evento.preventDefault();
      ultimo.focus();
    } else if (!evento.shiftKey && document.activeElement === ultimo) {
      evento.preventDefault();
      primeiro.focus();
    }
  });

  aplicarOrdem();
  atualizarContagem();
  return {
    abrir,
    fechar,
    fecharPeloSistema,
    estaAberto,
    definirDisponivel,
    atualizarContexto,
    atualizarContagem,
    aplicarOrdem,
  };
}
