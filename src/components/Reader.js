/**
 * ============================================================================
 *  Reader.js — tela de leitura (Etapa 5)
 *
 *  • Material 3 Dark nativo (tokens em main.css/reader.css)
 *  • Temas da leitura (dia · noite · kindle): escolhidos na própria tela e
 *    aplicados em <html data-leitura> — valem só aqui (o app tem o seu tema)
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
 *   favoritos?: Set<number>,
 *   cores?: Map<number, string>,
 *   capitulosConcluidos?: number[],
 *   onTapVersiculo?: Function, onTapTitulo?: Function,
 *   onMudarCapitulo?: Function, onIrCapitulo?: Function,
 *   onCapituloConcluido?: Function,
 *   onCapituloDesmarcado?: Function,
 * }} props
 * @returns {{ destruir: Function, elemento: HTMLElement }}
 */
export function renderReader(container, props) {
  const {
    livro,
    capitulo,
    versiculos = [],
    favoritos = new Set(),
    cores = new Map(),
    capitulosConcluidos = [],
    onTapVersiculo,
    onTapTitulo,
    onMudarCapitulo,
    onIrCapitulo,
    onCapituloConcluido,
    onCapituloDesmarcado,
    onAbrirReferencia,
  } = props;

  limpar(container);

  const referencia = `${livro.nome} ${capitulo}`;

  // Capítulos já marcados como lidos (marcação manual: “✓ Marcar lido” / “↺ Desmarcar”).
  const concluidos = new Set((capitulosConcluidos || []).map(Number));
  const jaLido = concluidos.has(Number(capitulo));

  // ------------------------------------------------------------------ palco
  const palco = el('div', { class: 'leitor', dataset: { arrastando: 'false' } });

  // ------------------------------------------------------------- cabeçalho
  palco.append(
    el('header', { class: 'capitulo__topo' },
      el('h2', { class: 'capitulo__referencia' }, referencia),
    ),
  );

  // ------------------------------------------------------- texto com perícopes
  const texto = el('article', { class: 'texto', 'aria-label': `Texto de ${referencia}` });
  versiculos.forEach((v) => {
    if (v.titulo_subtitulo) {
      // O título também é “selecionável”: tocar abre a gaveta com “✝ Palavra”
      // (salva o título na linha do tempo, ancorado neste versículo).
      const tituloPericope = el('h3', {
        class: 'pericope',
        role: 'button',
        tabindex: '0',
        'aria-label': `${v.titulo_subtitulo} — abrir ações do título`,
        title: 'Título da perícope — toque para salvar como Palavra',
      }, v.titulo_subtitulo);

      const abrirTitulo = () => {
        onTapTitulo?.({ ...v, livro_nome: livro.nome }, `${referencia}:${v.numero}`);
      };
      tituloPericope.addEventListener('click', abrirTitulo);
      tituloPericope.addEventListener('keydown', (evento) => {
        if (evento.key === 'Enter' || evento.key === ' ') {
          evento.preventDefault();
          abrirTitulo();
        }
      });

      texto.append(tituloPericope);
    }
    const classes = ['versiculo'];
    if (v.paragrafo) classes.push('versiculo--paragrafo');
    if (favoritos.has(Number(v.id))) classes.push('versiculo--favorito');

    const linha = el('p', {
      class: classes.join(' '),
      dataset: { id: String(v.id), numero: String(v.numero) },
      role: 'button',
      tabindex: '0',
      'aria-label': `${referencia}:${v.numero}`,
    },
      el('span', { class: 'versiculo__numero' }, String(v.numero)),
      el('span', { class: 'versiculo__texto' }, v.texto),
    );

    // Cor de marcação (favorito com cor) — pinta o fundo e a barra lateral.
    const cor = cores.get(Number(v.id));
    if (cor) linha.dataset.cor = cor;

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
  palco.append(texto);

  // ------------------------------------------------------------ navegação
  const temAnterior = capitulo > 1;
  const temProximo = capitulo < Number(livro.total_capitulos);

  // Grade de capítulos (abre pelo botão do meio: “12 / 150”)
  const grade = el('div', { class: 'grade-capitulos', hidden: true });
  for (let n = 1; n <= Number(livro.total_capitulos); n += 1) {
    const capituloLido = concluidos.has(n);
    grade.append(
      el('button', {
        type: 'button',
        dataset: { atual: String(n === Number(capitulo)), lido: String(capituloLido) },
        'aria-label': `Ir para o capítulo ${n}${capituloLido ? ' — lido' : ''}`,
        title: capituloLido ? `Capítulo ${n} — lido` : `Capítulo ${n}`,
        onclick: () => {
          grade.hidden = true;
          botaoPosicao.setAttribute('aria-expanded', 'false');
          if (n !== Number(capitulo)) onIrCapitulo?.(n);
        },
      }, String(n)),
    );
  }

  // Botão do meio: SEMPRE “12 / 150” — abre a grade de capítulos.
  const rotuloPosicao = () => `${capitulo} / ${livro.total_capitulos}`;
  const botaoPosicao = el('button', {
    class: 'capitulo__posicao',
    type: 'button',
    title: 'Escolher capítulo',
    'aria-expanded': 'false',
    'aria-controls': 'grade-capitulos',
  }, rotuloPosicao());
  botaoPosicao.addEventListener('click', () => {
    const abrindo = grade.hidden;
    grade.hidden = !abrindo;
    botaoPosicao.setAttribute('aria-expanded', String(abrindo));
    botaoPosicao.textContent = abrindo ? 'fechar ✕' : rotuloPosicao();
    if (abrindo) grade.querySelector('[data-atual="true"]')?.scrollIntoView({ block: 'nearest' });
  });
  grade.id = 'grade-capitulos';

  // “✓ Marcar lido” / “↺ Desmarcar” — marcação MANUAL e REVERSÍVEL, em todo
  // capítulo: marcar soma na barra da Home; desmarcar tira na hora.
  let lido = jaLido;
  const botaoLido = el('button', { type: 'button', onclick: () => alternarLido() });
  const atualizarBotaoLido = () => {
    botaoLido.textContent = lido ? '↺ Desmarcar' : '✓ Marcar lido';
    botaoLido.className = `btn btn--full ${lido ? 'btn--outline' : 'btn--tonal'}`;
    botaoLido.title = lido
      ? 'Desmarcar este capítulo (volta a não lido)'
      : 'Marcar este capítulo como lido';
  };
  const alternarLido = () => {
    lido = !lido;
    atualizarBotaoLido();
    const botaoAtual = grade.querySelector('[data-atual="true"]');
    if (botaoAtual) {
      botaoAtual.setAttribute('data-lido', String(lido));
      botaoAtual.setAttribute('aria-label', `Ir para o capítulo ${capitulo}${lido ? ' — lido' : ''}`);
      botaoAtual.title = lido ? `Capítulo ${capitulo} — lido` : `Capítulo ${capitulo}`;
    }
    if (lido) onCapituloConcluido?.();
    else onCapituloDesmarcado?.();
  };
  atualizarBotaoLido();

  // Referências do capítulo (como nas Bíblias impressas): fica fechada no fim do
  // capítulo e é preenchida pelo app assim que a consulta chega (sem travar a
  // leitura). O bloco só aparece quando existe algo para mostrar.
  const referenciasBloco = el('details', { class: 'capitulo__referencias', hidden: true },
    el('summary', {}, 'Referências do capítulo'),
    el('div', { class: 'capitulo__referencias-lista' }),
  );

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
    el('div', { class: 'capitulo__marcar' }, botaoLido),
    referenciasBloco,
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

  return {
    elemento: palco,
    /** Mostra as referências do capítulo (lista por versículo, com toque para ir). */
    definirReferencias: (lista) => {
      const itens = (lista || []).filter((linha) => linha.referencias?.length);
      if (!itens.length) {
        referenciasBloco.hidden = true;
        return;
      }
      const caixa = referenciasBloco.querySelector('.capitulo__referencias-lista');
      limpar(caixa);
      itens.forEach((linha) => {
        caixa.append(
          el('div', { class: 'referencias-linha' },
            el('span', { class: 'referencias-linha__numero' }, String(linha.numero)),
            el('span', { class: 'referencias-linha__itens' },
              ...linha.referencias.map((r) =>
                el('button', {
                  class: 'referencias-chip',
                  type: 'button',
                  title: r.destino ? `Ir para ${r.rotulo}` : r.rotulo,
                  onclick: r.destino ? () => onAbrirReferencia?.(r.destino) : null,
                }, r.rotulo)),
            ),
          ),
        );
      });
      referenciasBloco.hidden = false;
    },
    destruir: () => {
      limparSwipe?.();
      document.removeEventListener('keydown', aoTeclado);
      limpar(container);
    },
  };
}
