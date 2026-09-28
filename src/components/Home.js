/**
 * ============================================================================
 *  Home.js — tela inicial: cards dos 66 livros com barra de progresso
 *  (Etapa 5.1) + continuar leitura + busca no texto + filtros VT/NT.
 * ============================================================================
 */
import { el, limpar, numeroBr, debounce } from '../utils/dom.js';

/**
 * @param {HTMLElement} container
 * @param {{
 *   livros: Array<object>, progressoPorLivro: Map<number, object>,
 *   prontos: Set<number>, busca: string, testamento: 'TODOS'|'VT'|'NT',
 *   resultadosBusca: Array<object>|null, continuar: object|null,
 *   onAbrirLivro: Function, onAbrirVersiculo: Function, onBuscar: Function,
 *   onFiltrar: Function, onIrParaDownload: Function
 * }} estado
 */
export function renderHome(container, estado) {
  const {
    livros = [],
    progressoPorLivro = new Map(),
    prontos = new Set(),
    busca = '',
    testamento = 'TODOS',
    resultadosBusca = null,
    continuar = null,
    onAbrirLivro,
    onAbrirVersiculo,
    onBuscar,
    onFiltrar,
    onIrParaDownload,
  } = estado;

  limpar(container);
  const frag = document.createDocumentFragment();

  // ---------------- Continuar leitura ----------------
  if (continuar) {
    frag.append(
      el('div', { class: 'painel', style: { marginBottom: '14px' } },
        el('div', { class: 'painel__linha' },
          el('div', {},
            el('p', { class: 'painel__titulo' }, 'Continuar leitura'),
            el('p', { class: 'painel__texto', style: { margin: 0 } },
              `${continuar.nome} ${continuar.capitulo} · ${Math.round(continuar.porcentagem || 0)}% concluído`),
          ),
          el('button', {
            class: 'btn btn--filled btn--small',
            type: 'button',
            onclick: () => onAbrirLivro?.(continuar.livro, continuar.capitulo),
          }, 'Continuar'),
        ),
      ),
    );
  }

  // ---------------- Busca ----------------
  const campoBusca = el('input', {
    type: 'search',
    placeholder: 'Buscar texto (ex.: “porque Deus amou”)',
    value: busca,
    'aria-label': 'Buscar no texto bíblico',
    enterkeyhint: 'search',
  });
  campoBusca.addEventListener('input', debounce((evento) => onBuscar?.(evento.target.value), 300));
  frag.append(el('div', { class: 'campo', style: { marginBottom: '8px' } }, campoBusca));

  // ---------------- Filtros ----------------
  const filtros = [
    ['TODOS', 'Todos'],
    ['VT', 'Velho Testamento'],
    ['NT', 'Novo Testamento'],
  ];
  const linhaFiltros = el('div', {
    style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '4px 0 14px' },
  });
  filtros.forEach(([valor, rotulo]) => {
    linhaFiltros.append(
      el('button', {
        class: `btn btn--small ${testamento === valor ? 'btn--tonal' : 'btn--outline'}`,
        type: 'button',
        'aria-pressed': testamento === valor,
        onclick: () => onFiltrar?.(valor),
      }, rotulo),
    );
  });
  frag.append(linhaFiltros);

  // ---------------- Resultados da busca ----------------
  if (resultadosBusca) {
    frag.append(el('div', { class: 'section-title' },
      el('h2', {}, 'Resultados'),
      el('span', {}, `${resultadosBusca.length} versículos`),
    ));
    if (!resultadosBusca.length) {
      frag.append(el('p', { class: 'vazio' },
        'Nada encontrado. Baixe a Bíblia para buscar em todos os livros.'));
    } else {
      const lista = el('div', { class: 'lista', style: { marginBottom: '18px' } });
      resultadosBusca.slice(0, 40).forEach((v) => {
        lista.append(
          el('button', {
            class: 'item-lista',
            type: 'button',
            onclick: () => onAbrirVersiculo?.(v),
          },
            el('span', { class: 'item-lista__ref' },
              `${v.livro_nome || v.abreviacao || ''} ${v.capitulo}:${v.numero}`.trim()),
            el('span', { class: 'item-lista__texto' }, v.texto),
          ),
        );
      });
      frag.append(lista);
    }
  }

  // ---------------- Grid de livros (cards com progresso) ----------------
  const visiveis =
    testamento === 'TODOS' ? livros : livros.filter((l) => l.testamento === testamento);
  const totalBaixados = visiveis.filter((l) => prontos.has(Number(l.id))).length;

  frag.append(el('div', { class: 'section-title' },
    el('h2', {},
      testamento === 'NT' ? 'Novo Testamento' : testamento === 'VT' ? 'Velho Testamento' : 'Livros'),
    el('span', {}, `${totalBaixados}/${visiveis.length} offline`),
  ));

  const grid = el('div', { class: 'grid-livros' });
  visiveis.forEach((livro) => {
    const progresso = progressoPorLivro.get(Number(livro.id)) || null;
    const porcentagem = Math.round(progresso?.porcentagem || 0);
    const offline = prontos.has(Number(livro.id));

    grid.append(
      el('button', {
        class: 'card-livro',
        type: 'button',
        dataset: { offline: String(offline) },
        'aria-label': `${livro.nome}, ${livro.total_capitulos} capítulos, ${porcentagem}% lido`,
        onclick: () => onAbrirLivro?.(livro, progresso?.capitulo || 1),
      },
        el('span', { class: 'card-livro__badge' }, offline ? 'offline' : `${livro.total_capitulos} cap.`),
        el('span', { class: 'card-livro__sigla' }, livro.abreviacao),
        el('span', { class: 'card-livro__nome' }, livro.nome),
        el('span', { class: 'card-livro__meta' },
          progresso ? `Cap. ${progresso.capitulo} · ${porcentagem}%` : 'Não iniciado'),
        el('div', { class: 'progress' },
          el('div', { class: 'progress__bar', style: { width: `${porcentagem}%` } })),
      ),
    );
  });
  frag.append(grid);

  // ---------------- Convite ao download ----------------
  if (prontos.size === 0) {
    frag.append(
      el('div', { class: 'painel', style: { marginTop: '16px' } },
        el('p', { class: 'painel__titulo' }, 'Leve a Bíblia no bolso'),
        el('p', { class: 'painel__texto' },
          'Toque em “Descarregar Aplicativo” para gravar os 66 livros no armazenamento local ' +
          '(IndexedDB) e ler sem internet. O download é feito livro por livro, sem travar o app.'),
        el('button', {
          class: 'btn btn--tonal btn--full',
          type: 'button',
          onclick: () => onIrParaDownload?.(),
        }, `Descarregar Aplicativo · ${numeroBr(31102)} versículos`),
      ),
    );
  }

  container.append(frag);
  return { destruir: () => limpar(container), campoBusca };
}
