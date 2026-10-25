/**
 * ============================================================================
 *  railFlutuante.js — barra de fonte arrastável (encosta na lateral e vira alça)
 *
 *  • Arrastar na vertical  → move a barra (a posição fica salva no aparelho).
 *  • Arrastar para a borda → a barra encosta e some, deixando só uma ALÇA.
 *  • Tocar (ou puxar a alça) → traz de volta.
 *  • Arrastar atravessando a tela → troca de lado (direita ↔ esquerda).
 *  • Toque nos botões +/– continua ajustando a fonte normalmente.
 *  • O estado “encostada” fica salvo (`railEncostada`): fechar e abrir o app
 *    não traz a barra de volta para a tela.
 *
 *  Sem dependências: pointer events + prefs do projeto (utils/device.js).
 * ============================================================================
 */
import { getPrefs, setPref } from './device.js';

const MARGEM = 8;       // afastamento da borda quando aberta
const ENCOSTO = 26;     // arrasto mínimo na direção da borda para encostar
const ALCA = 20;        // px da barra que ficam à mostra quando encostada
const LIMITE_GESTO = 6; // px até considerar que foi toque (não arrasto)

export function ativarRailFlutuante(elemento) {
  if (!elemento) return { atualizar: () => {} };

  const prefs = getPrefs();
  let lado = prefs.railLado === 'esquerda' ? 'esquerda' : 'direita';
  let topo = Number.isFinite(prefs.railTopo) ? Number(prefs.railTopo) : null;
  // Lembra o estado entre sessões: quem embute a barra quer encontrá-la assim
  // ao reabrir o app (a alça continua visível para trazê-la de volta).
  let encostada = prefs.railEncostada === true;

  /** Salva o estado “embutida/aberta” junto das outras preferências do rail. */
  function definirEncostada(valor) {
    if (encostada === valor) return;
    encostada = valor;
    setPref('railEncostada', valor);
  }

  /** Aplica lado, altura e o estado encostada/aberta. */
  function atualizar({ animar = true } = {}) {
    elemento.dataset.lado = lado;
    elemento.dataset.encostada = encostada ? 'true' : 'false';
    if (!animar) elemento.style.transition = 'none';
    if (elemento.hidden) {
      if (!animar) elemento.style.transition = ''; // fora da tela: não deixa travado
      return;
    }
    const largura = elemento.offsetWidth || 56;
    const altura = elemento.offsetHeight || 140;
    if (!altura) return;
    if (topo == null) topo = Math.round((window.innerHeight - altura) / 2);
    const maximo = Math.max(MARGEM, window.innerHeight - altura - MARGEM);
    topo = Math.min(Math.max(MARGEM, topo), maximo);
    elemento.style.top = `${topo}px`;
    const recuo = encostada ? -(largura - ALCA) : MARGEM;
    if (lado === 'direita') {
      elemento.style.right = `${recuo}px`;
      elemento.style.left = '';
    } else {
      elemento.style.left = `${recuo}px`;
      elemento.style.right = '';
    }
    if (!animar) requestAnimationFrame(() => { elemento.style.transition = ''; });
  }

  let inicio = null;
  let eixo = null;
  let dx = 0;
  let dy = 0;

  const aoDescer = (evento) => {
    if (evento.button != null && evento.button !== 0) return;
    inicio = { x: evento.clientX, y: evento.clientY, topo: topo ?? elemento.offsetTop, encostada };
    eixo = null;
    dx = 0;
    dy = 0;
    elemento.dataset.arrastando = 'true';
    try { elemento.setPointerCapture(evento.pointerId); } catch { /* navegador sem captura */ }
  };

  const aoMover = (evento) => {
    if (!inicio) return;
    dx = evento.clientX - inicio.x;
    dy = evento.clientY - inicio.y;
    if (!eixo) {
      if (Math.abs(dx) < LIMITE_GESTO && Math.abs(dy) < LIMITE_GESTO) return;
      eixo = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    }
    elemento.style.transition = 'none';
    elemento.style.transform = eixo === 'y' ? `translateY(${dy}px)` : `translateX(${dx}px)`;
  };

  const aoSoltar = (evento) => {
    if (!inicio) return;
    const eraEncostada = inicio.encostada;
    elemento.dataset.arrastando = 'false';
    elemento.style.transform = '';

    if (eixo === 'y') {
      topo = inicio.topo + dy;
      setPref('railTopo', Math.round(topo));
      atualizar();
    } else if (eixo === 'x') {
      // paraDentro > 0 = empurrou na direção da borda onde ela está encostada
      const paraDentro = lado === 'direita' ? dx : -dx;
      if (eraEncostada) {
        if (paraDentro < -LIMITE_GESTO) definirEncostada(false); // puxou a alça: abre
      } else if (paraDentro > ENCOSTO) {
        definirEncostada(true); // empurrou contra a lateral: encosta
      } else if (-paraDentro > window.innerWidth / 3) {
        lado = lado === 'direita' ? 'esquerda' : 'direita'; // atravessou a tela
      }
      setPref('railLado', lado);
      atualizar();
    } else {
      // Toque: só TIRA da lateral (encostar por toque escondia a barra sem
      // querer — agora só o arrasto contra a borda encosta). Nos botões +/– o
      // toque é do próprio botão.
      const noBotao = evento?.target?.closest?.('button');
      if (!noBotao && eraEncostada) {
        definirEncostada(false);
        atualizar();
      }
    }
    try { elemento.releasePointerCapture?.(evento.pointerId); } catch { /* ignora */ }
    inicio = null;
    eixo = null;
    dx = 0;
    dy = 0;
  };

  elemento.addEventListener('pointerdown', aoDescer);
  elemento.addEventListener('pointermove', aoMover);
  elemento.addEventListener('pointerup', aoSoltar);
  elemento.addEventListener('pointercancel', aoSoltar);
  window.addEventListener('resize', () => atualizar({ animar: false }));

  atualizar({ animar: false });
  return { atualizar };
}
