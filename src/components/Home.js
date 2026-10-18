/**
 * ============================================================================
 *  Home.js — tela inicial: lista dos 66 livros (grade OU lista) com barra de
 *  progresso + continuar leitura + busca no texto + filtro por testamento
 *  (Todos · Antigo · Novo) + painel “Minhas Palavras” (linha do tempo).
 * ============================================================================
 */
import { el, limpar, debounce, formatarData } from '../utils/dom.js';

/**
 * @param {HTMLElement} container
 * @param {{
 *   livros: Array<object>, progressoPorLivro: Map<number, object>,
 *   prontos: Set<number>, busca: string, testamento: 'TODOS'|'VT'|'NT',
 *   resultadosBusca: Array<object>|null, continuar: object|null,
 *   palavras: Array<object>,
 *   visualizacao: 'grade'|'lista',
 *   onAbrirLivro: Function, onAbrirVersiculo: Function, onBuscar: Function,
 *   onFiltrar: Function, onMudarVisualizacao: Function, onAbrirPalavras: Function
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
    palavras = [],
    visualizacao = 'grade',
    onAbrirLivro,
    onAbrirVersiculo,
    onBuscar,
    onFiltrar,
    onMudarVisualizacao,
    onAbrirPalavras,
  } = estado;

  limpar(container);
  const frag = document.createDocumentFragment();

  /** Nome completo do livro (a interface nunca mostra abreviações). */
  const nomeDoLivro = (id) => livros.find((l) => Number(l.id) === Number(id))?.nome || '';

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

  // ---------------- Minhas Palavras (linha do tempo) ----------------
  // Só aparece quando existe pelo menos uma Palavra salva — a Home fica limpa
  // para quem ainda não usou o recurso.
  if (palavras.length) {
    frag.append(
      el('div', { class: 'painel', style: { marginBottom: '14px' } },
        el('div', { class: 'painel__linha' },
          el('div', {},
            el('p', { class: 'painel__titulo' }, 'Minhas Palavras'),
            el('p', { class: 'painel__texto', style: { margin: 0 } },
              `${palavras.length === 1 ? '1 Palavra salva' : `${palavras.length} Palavras salvas`}`
              + ` · última em ${formatarData(palavras[0].criado_em)}`),
          ),
          el('button', {
            class: 'btn btn--tonal btn--small',
            type: 'button',
            onclick: () => onAbrirPalavras?.(),
          }, 'Abrir'),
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

  // ---------------- Filtros (segmentado, sempre em uma linha) ----------------
  const filtros = [
    ['TODOS', 'Todos', 'Todos os livros'],
    ['VT', 'Antigo', 'Antigo Testamento'],
    ['NT', 'Novo', 'Novo Testamento'],
  ];
  const linhaFiltros = el('div', { class: 'segmentado', role: 'group', 'aria-label': 'Filtrar por testamento' });
  filtros.forEach(([valor, rotulo, titulo]) => {
    linhaFiltros.append(
      el('button', {
        class: 'segmentado__op',
        type: 'button',
        title: titulo,
        'aria-label': titulo,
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
              `${v.livro_nome || nomeDoLivro(v.livro_id)} ${v.capitulo}:${v.numero}`.trim()),
            el('span', { class: 'item-lista__texto' }, v.texto),
          ),
        );
      });
      frag.append(lista);
    }
  }

  // ---------------- Livros (grade ou lista) ----------------
  const visiveis =
    testamento === 'TODOS' ? livros : livros.filter((l) => l.testamento === testamento);
  const totalBaixados = visiveis.filter((l) => prontos.has(Number(l.id))).length;
  const emLista = visualizacao === 'lista';

  // Botão único que alterna grade ⇄ lista (preferência fica salva no aparelho).
  const iconeLista = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h2v2H4V6zm4 1h12v1H8V7zM4 11h2v2H4v-2zm4 1h12v1H8v-1zM4 16h2v2H4v-2zm4 1h12v1H8v-1z"/></svg>';
  const iconeGrade = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm9 0h7v7h-7v-7z"/></svg>';
  const botaoVisualizacao = el('button', {
    class: 'icon-btn icon-btn--small',
    type: 'button',
    'aria-label': emLista ? 'Ver como grade' : 'Ver como lista',
    title: emLista ? 'Ver como grade' : 'Ver como lista',
    html: emLista ? iconeGrade : iconeLista,
    onclick: () => onMudarVisualizacao?.(emLista ? 'grade' : 'lista'),
  });

  frag.append(el('div', { class: 'section-title' },
    el('h2', {},
      testamento === 'NT' ? 'Novo Testamento' : testamento === 'VT' ? 'Antigo Testamento' : 'Livros'),
    el('span', { class: 'section-title__acoes' },
      el('span', { title: 'Livros baixados neste aparelho' }, `${totalBaixados}/${visiveis.length}`),
      botaoVisualizacao,
    ),
  ));

  const bloco = el('div', { class: emLista ? 'lista-livros' : 'grid-livros' });
  visiveis.forEach((livro) => {
    const progresso = progressoPorLivro.get(Number(livro.id)) || null;
    const porcentagem = Math.round(progresso?.porcentagem || 0);
    const offline = prontos.has(Number(livro.id));
    // Capítulos concluídos (a contagem só sobe ao chegar ao fim do capítulo).
    const lidos = Number(progresso?.capitulos_lidos) || 0;
    const rotuloAcessivel = `${livro.nome}, ${livro.total_capitulos} capítulos, ${porcentagem}% lido`;

    if (emLista) {
      bloco.append(
        el('button', {
          class: 'item-livro',
          type: 'button',
          dataset: { offline: String(offline) },
          'aria-label': rotuloAcessivel,
          onclick: () => onAbrirLivro?.(livro, progresso?.capitulo || 1),
        },
          el('span', { class: 'item-livro__info' },
            el('span', { class: 'item-livro__nome' }, livro.nome),
            el('span', { class: 'item-livro__meta' },
              progresso
                ? `${lidos} de ${livro.total_capitulos} capítulos · ${porcentagem}% concluído`
                : `${livro.total_capitulos} capítulos · não iniciado`),
            el('div', { class: 'progress' },
              el('div', { class: 'progress__bar', style: { width: `${porcentagem}%` } })),
          ),
          el('span', { class: 'item-livro__fim' },
            offline ? el('span', { class: 'tag-mini' }, 'baixado') : null,
            el('span', { class: 'item-livro__chevron', 'aria-hidden': 'true' }, '›'),
          ),
        ),
      );
      return;
    }

    bloco.append(
      el('button', {
        class: 'card-livro',
        type: 'button',
        dataset: { offline: String(offline) },
        'aria-label': rotuloAcessivel,
        onclick: () => onAbrirLivro?.(livro, progresso?.capitulo || 1),
      },
        el('span', { class: 'card-livro__badge' }, offline ? 'baixado' : `${livro.total_capitulos} cap.`),
        el('span', { class: 'card-livro__nome' }, livro.nome),
        el('span', { class: 'card-livro__meta' },
          progresso ? `${lidos} de ${livro.total_capitulos} capítulos · ${porcentagem}%` : 'Não iniciado'),
        el('div', { class: 'progress' },
          el('div', { class: 'progress__bar', style: { width: `${porcentagem}%` } })),
      ),
    );
  });
  frag.append(bloco);

  container.append(frag);
  return { destruir: () => limpar(container), campoBusca };
}
