/**
 * ============================================================================
 *  Reader.js — tela de leitura (Etapa 5)
 *
 *  • Material 3 Dark nativo (tokens em main.css/reader.css)
 *  • Modo Kindle: aplica o tema sépia + serifada no <html data-kindle>
 *  • Perícopes ARC: `titulo_subtitulo` vira cabeçalho do bloco
 *  • Swipe horizontal com threshold de ÂNGULO (utils/swipe.js) → troca capítulo
 *  • Tocar no versículo abre a gaveta inferior (BottomSheet)
 * ============================================================================
 */
import { el, limpar } from '../utils/dom.js';
import { anexarSwipe } from '../utils/swipe.js';

/**
 * @param {HTMLElement} container
 * @param {{
 *   livro: object, capitulo: number, versiculos: Array<object>,
 *   favoritos?: Set<number>, origem?: string, porcentagem?: number,
 *   onTapVersiculo?: Function, onMudarCapitulo?: Function, onIrCapitulo?: Function,
 *   onCapituloConcluido?: Function
 * }} props
 * @returns {{ destruir: Function, elemento: HTMLElement }}
 */
export function renderReader(container, props) {
  const {
    livro,
    capitulo,
    versiculos = [],
    favoritos = new Set(),
    origem = 'local',
    porcentagem = 0,
    onTapVersiculo,
    onMudarCapitulo,
    onIrCapitulo,
    onCapituloConcluido,
  } = props;

  limpar(container);

  const referencia = `${livro.nome} ${capitulo}`;
  const siglaOrigem = {
    local: 'Salvo no aparelho',
    supabase: 'Da internet',
    estatico: 'Incluído no app',
  }[origem] || origem;

  // ------------------------------------------------------------------ palco
  const palco = el('div', { class: 'leitor', dataset: { arrastando: 'false' } });

  // ------------------------------------------------------------- cabeçalho
  palco.append(
    el('header', { class: 'capitulo__topo' },
      el('h2', { class: 'capitulo__referencia' }, referencia),
      el('div', { class: 'capitulo__resumo' },
        el('span', { class: `tag ${origem === 'supabase' ? 'tag--rede' : 'tag--offline'}` }, siglaOrigem),
        el('span', { class: 'tag' }, `${versiculos.length} versículos`),
        el('span', { class: 'tag' }, `${Math.round(porcentagem)}% do livro`),
        el('span', { class: 'tag' }, `${livro.abreviacao} ${capitulo}/${livro.total_capitulos}`),
      ),
    ),
  );

  // ------------------------------------------------------- texto com perícopes
  const texto = el('article', { class: 'texto', 'aria-label': `Texto de ${referencia}` });
  versiculos.forEach((v) => {
    if (v.titulo_subtitulo) {
      texto.append(el('h3', { class: 'pericope' }, v.titulo_subtitulo));
    }
    const classes = ['versiculo'];
    if (v.paragrafo) classes.push('versiculo--paragrafo');
    if (favoritos.has(Number(v.id))) classes.push('versiculo--favorito');

    const linha = el('p', {
      class: classes.join(' '),
      dataset: { id: String(v.id) },
      role: 'button',
      tabindex: '0',
      'aria-label': `${referencia}:${v.numero}`,
    },
      el('span', { class: 'versiculo__numero' }, String(v.numero)),
      el('span', { class: 'versiculo__texto' }, v.texto),
    );

    const abrir = () => {
      palco.querySelectorAll('.versiculo--ativo').forEach((n) => n.classList.remove('versiculo--ativo'));
      linha.classList.add('versiculo--ativo');
      onTapVersiculo?.({ ...v, livro_nome: livro.nome }, `${referencia}:${v.numero}`);
    };
    linha.addEventListener('click', abrir);
    linha.addEventListener('keydown', (evento) => {
      if (evento.key === 'Enter' || evento.key === ' ') {
        evento.preventDefault();
        abrir();
      }
    });

    texto.append(linha);
  });

  // Marco invisível no fim do texto: quando aparece na tela, o capítulo foi
  // percorrido até o fim — só então ele conta como lido.
  const fimDoTexto = el('div', { class: 'fim-texto', 'aria-hidden': 'true', style: { height: '1px' } });
  texto.append(fimDoTexto);
  palco.append(texto);

  // ------------------------------------------------------------ navegação
  const temAnterior = capitulo > 1;
  const temProximo = capitulo < Number(livro.total_capitulos);

  // Grade de capítulos (abre pelo botão do meio: “12 / 150”)
  const grade = el('div', { class: 'grade-capitulos', hidden: true });
  for (let n = 1; n <= Number(livro.total_capitulos); n += 1) {
    grade.append(
      el('button', {
        type: 'button',
        dataset: { atual: String(n === Number(capitulo)) },
        'aria-label': `Ir para o capítulo ${n}`,
        onclick: () => {
          grade.hidden = true;
          botaoPosicao.setAttribute('aria-expanded', 'false');
          if (n !== Number(capitulo)) onIrCapitulo?.(n);
        },
      }, String(n)),
    );
  }

  const botaoPosicao = el('button', {
    class: 'capitulo__posicao',
    type: 'button',
    title: 'Escolher capítulo',
    'aria-expanded': 'false',
    'aria-controls': 'grade-capitulos',
  }, `${capitulo} / ${livro.total_capitulos}`);
  botaoPosicao.addEventListener('click', () => {
    const abrindo = grade.hidden;
    grade.hidden = !abrindo;
    botaoPosicao.setAttribute('aria-expanded', String(abrindo));
    botaoPosicao.textContent = abrindo ? 'fechar ✕' : `${capitulo} / ${livro.total_capitulos}`;
    if (abrindo) grade.querySelector('[data-atual="true"]')?.scrollIntoView({ block: 'nearest' });
  });
  grade.id = 'grade-capitulos';

  palco.append(
    el('nav', { class: 'capitulo__nav', 'aria-label': 'Navegação de capítulos' },
      el('button', {
        class: 'btn btn--outline',
        type: 'button',
        disabled: !temAnterior,
        onclick: () => onMudarCapitulo?.(-1),
      }, '‹ Anterior'),
      botaoPosicao,
      el('button', {
        class: 'btn btn--outline',
        type: 'button',
        disabled: !temProximo,
        onclick: () => onMudarCapitulo?.(1),
      }, 'Próximo ›'),
    ),
    grade,
  );

  container.append(palco);

  // -------------------------------------------------- gestos (swipe) + teclado
  const limparSwipe = anexarSwipe(palco, {
    onMover: ({ followUp, direcao, valido }) => {
      if (!valido) return;
      palco.dataset.arrastando = 'true';
      palco.style.transform = `translateX(${followUp * 8 * direcao}%)`;
    },
    onCancelar: () => {
      palco.dataset.arrastando = 'false';
      palco.style.transform = '';
    },
    onEsquerda: () => {
      palco.dataset.arrastando = 'true';
      palco.classList.add('leitor--saindo-esquerda');
      onMudarCapitulo?.(1);
    },
    onDireita: () => {
      palco.dataset.arrastando = 'true';
      palco.classList.add('leitor--saindo-direita');
      onMudarCapitulo?.(-1);
    },
  });

  const aoTeclado = (evento) => {
    if (evento.target.closest?.('input, textarea, select')) return;
    if (evento.key === 'ArrowRight') onMudarCapitulo?.(1);
    if (evento.key === 'ArrowLeft') onMudarCapitulo?.(-1);
  };
  document.addEventListener('keydown', aoTeclado);

  // Fim do texto visível = capítulo lido (uma vez por abertura da tela).
  let concluido = false;
  const observador =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entradas) => {
          if (concluido || !entradas.some((e) => e.isIntersecting)) return;
          concluido = true;
          observador.disconnect();
          onCapituloConcluido?.();
        })
      : null;
  observador?.observe(fimDoTexto);

  return {
    elemento: palco,
    destruir: () => {
      observador?.disconnect();
      limparSwipe?.();
      document.removeEventListener('keydown', aoTeclado);
      limpar(container);
    },
  };
}
