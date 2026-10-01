/**
 * ============================================================================
 *  BottomSheet.js — gaveta inferior acionada ao tocar no versículo (Etapa 6)
 *
 *  Ações: ★ Favoritar (UUID local) · ✨ Estudar (aiService com failover) ·
 *  ⚖ Similaridade (Textus Receptus / pg_trgm) · 🔗 Referências · ⧉ Copiar
 *  + linha “Cor”: marca o versículo (favorito com cor — paleta do schema).
 * ============================================================================
 */
import { el, limpar, markdownSimples, toast } from '../utils/dom.js';
import { copiarTexto, citarVersiculo } from '../utils/clipboard.js';
import {
  alternarFavorito,
  buscarSimilares,
  buscarTextus,
  buscarReferencias,
  listarFavoritos,
} from '../services/bibliaService.js';
import { enviarRequisicaoEstudo } from '../services/aiService.js';
import { getUserId } from '../utils/device.js';

/** Paleta aceita pelo schema (`favoritos.cor`). */
const CORES = [
  ['amarelo', 'Amarelo'],
  ['verde', 'Verde'],
  ['azul', 'Azul'],
  ['rosa', 'Rosa'],
  ['roxo', 'Roxo'],
];

/**
 * Cria a gaveta (marcação já existente no index.html) e liga os comportamentos.
 * @returns {{ abrir: Function, fechar: Function, estaAberto: Function, anexarAcoesExtras: Function }}
 */
export function criarBottomSheet({ onAbrirVersiculo, onMarcarCor, onFavoritoMudou, corDoVersiculo } = {}) {
  const sheet = document.getElementById('bottom-sheet');
  const backdrop = document.getElementById('sheet-backdrop');
  const corpo = document.getElementById('sheet-body');
  const titulo = document.getElementById('sheet-title');
  const subtitulo = document.getElementById('sheet-subtitle');
  const btnFechar = document.getElementById('sheet-close');
  const grabber = document.getElementById('sheet-grabber');

  let contexto = null; // { versiculo, referencia }
  let acoesExtras = [];
  let entradaNoHistorico = false; // gaveta empilha 1 entrada para o "voltar" do sistema
  // Qual tela a gaveta está mostrando: as OPÇÕES (grade + cor) ou uma sub-tela
  // (Referências / Similaridade / Estudar). O “voltar” com sub-tela aberta
  // devolve as opções; só o próximo “voltar” fecha a gaveta.
  let vista = 'acoes'; // 'acoes' | 'sub'

  // ------------------------------------------------------------ abrir / fechar
  function abrir({ versiculo, referencia }) {
    contexto = { versiculo, referencia };
    titulo.textContent = referencia || 'Versículo';
    const texto = versiculo?.texto || '';
    subtitulo.textContent = texto.slice(0, 90) + (texto.length > 90 ? '…' : '');
    backdrop.hidden = false;
    sheet.hidden = false;
    requestAnimationFrame(() => {
      backdrop.dataset.aberto = 'true';
      sheet.dataset.aberto = 'true';
    });
    document.body.style.overflow = 'hidden';

    // Empilha uma entrada: o botão físico do Android fecha a gaveta.
    empilharEntradaNoHistorico();
    renderizarConteudo();
  }

  /**
   * Fecha a gaveta.
   * @param {{ viaHistorico?: boolean, semVoltarNoHistorico?: boolean }} opcoes
   *   viaHistorico=true quando o fechamento veio do popstate (não mexe no
   *   histórico de novo).
   *   semVoltarNoHistorico=true quando QUEM fechou já usou a entrada da gaveta:
   *   é o caso do clique numa referência que navega — a rota nova SUBSTITUI a
   *   entrada da gaveta, então nada de `history.back()` aqui (um “voltar”
   *   pendente + a troca de rota deixava o app mostrando o destino com o
   *   histórico parado no capítulo de origem: o “voltar” caía na tela inicial).
   */
  function fechar({ viaHistorico = false, semVoltarNoHistorico = false } = {}) {
    if (!viaHistorico && !semVoltarNoHistorico && entradaNoHistorico) {
      // Deixa o popstate concluir o fechamento: mantém o histórico limpo.
      history.back();
      return;
    }
    entradaNoHistorico = false;
    backdrop.dataset.aberto = 'false';
    sheet.dataset.aberto = 'false';
    document.body.style.overflow = '';
    setTimeout(() => {
      backdrop.hidden = true;
      sheet.hidden = true;
      sheet.style.transform = '';
    }, 240);
  }

  const estaAberto = () => !sheet.hidden;

  /** Garante (uma vez) a entrada da gaveta no histórico. */
  function empilharEntradaNoHistorico() {
    if (entradaNoHistorico) return false;
    try {
      history.pushState({ biblia: 'gaveta' }, '', location.hash || '#/');
      entradaNoHistorico = true;
      return true;
    } catch {
      entradaNoHistorico = false;
      return false;
    }
  }

  /**
   * “Voltar” de dentro da gaveta: se ela está numa sub-tela (Referências,
   * Similaridade ou Estudar), devolve as OPÇÕES e avisa que tratou — o
   * histórico NÃO é consumido (a entrada da gaveta fica onde está, e o próximo
   * “voltar” é que fecha). Devolve false quando já está nas opções.
   */
  function voltarUmaCamada() {
    if (vista !== 'sub') return false;
    renderizarConteudo(); // volta para a grade de ações + linha “Cor”
    return true;
  }

  btnFechar?.addEventListener('click', fechar);
  backdrop?.addEventListener('click', fechar);
  document.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape' && estaAberto()) fechar();
  });

  // ------------------------------------------- arrastar para baixo (descartar)
  let inicioY = null;
  const soltar = () => {
    if (inicioY == null) return;
    const altura = sheet.getBoundingClientRect().height;
    const deslocamento = Number(sheet.dataset.desloc || '0');
    sheet.dataset.arrastando = 'false';
    if (deslocamento > altura * 0.28) fechar();
    else sheet.style.transform = '';
    inicioY = null;
  };

  grabber?.addEventListener(
    'touchstart',
    (evento) => {
      inicioY = evento.touches[0].clientY;
      sheet.dataset.arrastando = 'true';
    },
    { passive: true },
  );

  sheet?.addEventListener(
    'touchmove',
    (evento) => {
      if (inicioY == null) return;
      const delta = Math.max(0, evento.touches[0].clientY - inicioY);
      sheet.dataset.desloc = String(delta);
      sheet.style.transform = `translateY(${delta}px)`;
    },
    { passive: true },
  );
  sheet?.addEventListener('touchend', soltar, { passive: true });
  sheet?.addEventListener('touchcancel', soltar, { passive: true });

  // ---------------------------------------------------------------- conteúdo
  function renderizarConteudo() {
    vista = 'acoes'; // o conteúdo padrão da gaveta SÃO as opções
    limpar(corpo);
    const { versiculo, referencia } = contexto || {};
    if (!versiculo) return;

    const grade = el('div', { class: 'acoes-grade' });

    // ★ Favoritar — usa o UUID anônimo local (Etapa 2.2 / 6.1)
    grade.append(
      botaoAcao('★', 'Favoritar', async (botao) => {
        try {
          const resultado = await alternarFavorito(versiculo, referencia);
          const favorito = Boolean(resultado.favorito);
          sheet.dataset.favorito = favorito ? '1' : '0';
          botao.dataset.ativo = String(favorito);
          botao.querySelector('.acao__rotulo').textContent = favorito ? 'Favoritado' : 'Favoritar';
          // Pinta (ou limpa) o versículo na hora, sem re-render da tela.
          onFavoritoMudou?.({
            versiculoId: Number(versiculo.id),
            favorito,
            cor: favorito ? resultado.registro?.cor || 'amarelo' : null,
          });
          toast(
            favorito ? `Favorito salvo · ${referencia}` : `Favorito removido · ${referencia}`,
            favorito ? 'ok' : 'info',
          );
        } catch (erro) {
          toast(`Não foi possível favoritar: ${erro?.message || erro}`, 'erro');
        }
      }),
    );

    // ✨ Estudar — IA com rotação de chaves e failover automático
    grade.append(botaoAcao('✨', 'Estudar', () => abrirEstudo(versiculo, referencia)));

    // ⚖ Similaridade — Textus Receptus + passagens paralelas (pg_trgm local/RPC)
    grade.append(
      botaoAcao('⚖', 'Similaridade', async () => {
        mostrarCarregando('Buscando passagens semelhantes e o Textus Receptus…');
        const [similares, textus] = await Promise.all([
          buscarSimilares(versiculo, { limite: 8 }),
          buscarTextus({
            livro_id: versiculo.livro_id,
            capitulo: versiculo.capitulo,
            numero: versiculo.numero,
            texto: versiculo.texto,
          }),
        ]);
        limpar(corpo);
        corpo.append(base);
        vista = 'sub'; // sub-tela: o “voltar” devolve as opções primeiro

        if (textus?.textus) {
          const tr = textus.textus;
          const strong = tr.strong_codes || [];
          corpo.append(
            el('div', { class: 'painel', style: { marginBottom: '12px' } },
              el('p', { class: 'painel__titulo' }, 'Textus Receptus × ARC'),

              // 1) o que o Textus diz, em português (leitura fiel ao TR)
              tr.traducao_literal
                ? el('p', { class: 'item-lista__ref' }, 'Como o Textus diz (em português)')
                : null,
              tr.traducao_literal
                ? el('p', { class: 'item-lista__texto' }, `“${tr.traducao_literal}”`)
                : el('p', { class: 'item-lista__meta' },
                  'Leitura em português do Textus ainda não cadastrada para este versículo.'),

              // 2) o que está na edição que a pessoa está lendo
              el('p', { class: 'item-lista__ref' }, 'Como está nesta edição (ARC)'),
              el('p', { class: 'item-lista__texto' }, `“${versiculo.texto}”`),

              // 3) a diferença entre os dois (só quando há o texto em português)
              textus.diferenca != null
                ? el('p', {
                  class: 'item-lista__meta',
                  title: 'Palavras de conteúdo iguais nos dois textos — sem contar “e”, “de”, “que”, acentos e flexões.',
                }, `Palavras em comum: ${100 - textus.diferenca}%`)
                : null,
              textus.comparacao
                && (textus.comparacao.soNaEdicao.length || textus.comparacao.soNoTextus.length)
                ? el('p', { class: 'item-lista__meta' },
                  'Palavras que mudam — '
                  + `só na ARC: ${textus.comparacao.soNaEdicao.slice(0, 6).join(', ') || '—'}`
                  + ` · só no Textus: ${textus.comparacao.soNoTextus.slice(0, 6).join(', ') || '—'}`)
                : null,

              // 4) o original, com legenda (grego, transliteração e Strong)
              tr.texto_grego ? el('p', { class: 'grego' }, tr.texto_grego) : null,
              tr.transliteracao
                ? el('p', { class: 'item-lista__meta' }, `Grego transliterado: ${tr.transliteracao}`)
                : null,
              strong.length
                ? el('p', { class: 'item-lista__meta' },
                    `Strong: ${strong.slice(0, 12).join(' · ')}`
                    + `${strong.length > 12 ? ` … (+${strong.length - 12})` : ''}`)
                : null,
              tr.variante ? el('p', { class: 'item-lista__meta' }, tr.variante) : null,
              el('p', { class: 'item-lista__meta' }, tr.fonte || ''),
            ),
          );
        }

        corpo.append(
          el('div', { class: 'section-title' },
            el('h2', {}, 'Passagens semelhantes'),
            el('span', {}, similares.origem === 'supabase' ? 'online' : 'no aparelho'),
          ),
          el('p', { class: 'item-lista__meta', style: { margin: '0 0 10px' } },
            'Semelhança de texto entre versículos desta edição (ARC). O Textus Receptus aparece acima, com a diferença calculada.'),
        );

        const lista = el('div', { class: 'lista' });
        if (!similares.resultados.length) {
          lista.append(
            el('p', { class: 'vazio' },
              'Nenhuma passagem semelhante no conteúdo já baixado. Baixe mais livros ou conecte-se.'),
          );
        }
        similares.resultados.forEach((r) => {
          lista.append(
            el('button', {
              class: 'item-lista',
              type: 'button',
              onclick: async () => {
                // Mesma regra das referências: navega primeiro; a rota substitui
                // a entrada da gaveta e o “voltar” volta para onde a pessoa lia.
                let navegou = false;
                try {
                  navegou = (await onAbrirVersiculo?.(r)) === true;
                } catch {
                  navegou = false; // erro ao abrir o destino: fecha a gaveta mesmo assim
                }
                fechar(navegou ? { semVoltarNoHistorico: true } : {});
              },
            },
              el('span', { class: 'item-lista__ref' },
                `${r.livro || ''} ${r.capitulo}:${r.versiculo ?? r.numero}`.trim()),
              el('span', { class: 'item-lista__texto' }, r.texto),
              el('span', { class: 'item-lista__meta' },
                `similaridade ${Math.round((r.similaridade || 0) * 100)}%`),
            ),
          );
        });
        corpo.append(lista);
      }),
    );

    // 🔗 Referências cruzadas (tabela `referencias`)
    grade.append(
      botaoAcao('🔗', 'Referências', async () => {
        mostrarCarregando('Carregando referências cruzadas…');
        const { referencias, origem } = await buscarReferencias(versiculo.id);
        limpar(corpo);
        vista = 'sub'; // sub-tela: o “voltar” devolve as opções primeiro
        corpo.append(
          grade,
          el('div', { class: 'section-title' },
            el('h2', {}, 'Referências cruzadas'),
            el('span', {}, origem === 'supabase' ? 'online' : 'no aparelho'),
          ),
        );
        const lista = el('div', { class: 'lista' });
        if (!referencias.length) {
          lista.append(
            el('p', { class: 'vazio' },
              'Este versículo ainda não tem referências cruzadas cadastradas.'),
          );
        }
        referencias.forEach((r) => {
          const destino = r.destino;
          // Clicável: abre o versículo da referência (quando ele está no aparelho).
          lista.append(
            el(destino ? 'button' : 'div', {
              class: 'item-lista',
              type: destino ? 'button' : null,
              onclick: destino
                ? async () => {
                    // Navega PRIMEIRO: a rota nova substitui a entrada da gaveta
                    // e o “voltar” do sistema cai na referência anterior (o
                    // capítulo de onde a pessoa clicou) — e não na tela inicial.
                    let navegou = false;
                    try {
                      navegou = (await onAbrirVersiculo?.(destino)) === true;
                    } catch {
                      navegou = false; // erro ao abrir o destino: fecha a gaveta mesmo assim
                    }
                    fechar(navegou ? { semVoltarNoHistorico: true } : {});
                  }
                : null,
            },
              el('span', { class: 'item-lista__ref' }, r.rotulo),
              destino ? el('span', { class: 'item-lista__texto' }, destino.texto) : null,
              r.descricao ? el('span', { class: 'item-lista__meta' }, r.descricao) : null,
            ),
          );
        });
        corpo.append(lista);
      }),
    );

    // ⧉ Copiar — Clipboard API com fallback execCommand
    grade.append(
      botaoAcao('⧉', 'Copiar', async (botao) => {
        const ok = await copiarTexto(citarVersiculo(versiculo, referencia));
        botao.dataset.ativo = String(ok);
        toast(ok ? 'Versículo copiado' : 'Não foi possível copiar', ok ? 'ok' : 'erro');
      }),
    );

    // Ações extras injetadas pelo app (ex.: “abrir capítulo”, “marcar lido”)
    acoesExtras.forEach((acao) => grade.append(botaoAcao(acao.icone, acao.rotulo, acao.executar)));

    // Grade de ações + linha “Cor” (a cor é gravada no favorito — schema aceita
    // amarelo/verde/azul/rosa/roxo — e o versículo fica marcado na leitura).
    const base = el('div', {}, grade, linhaDeCores(versiculo, referencia));
    corpo.append(base);

    // Estado inicial do botão Favoritar (leitura no IndexedDB, sem travar a UI)
    listarFavoritos()
      .then((favoritos) => {
        const marcado = favoritos.some((f) => Number(f.versiculo_id) === Number(versiculo.id));
        sheet.dataset.favorito = marcado ? '1' : '0';
        const botao = corpo.querySelector('.acao');
        if (botao) {
          botao.dataset.ativo = String(marcado);
          const rotulo = botao.querySelector('.acao__rotulo');
          if (rotulo) rotulo.textContent = marcado ? 'Favoritado' : 'Favoritar';
        }
      })
      .catch(() => null);
  }

  // ------------------------------------------------------------------ estudar
  /** Painel de estudo: monta a pergunta, dispara o failover e mostra o rastro. */
  async function abrirEstudo(versiculo, referencia) {
    const perguntaPadrao = `Explique ${referencia} em profundidade, destacando contexto e aplicação.`;
    limpar(corpo);
    vista = 'sub'; // sub-tela: o “voltar” devolve as opções primeiro

    const estado = el('div', { class: 'estudo' },
      el('span', { class: 'estudo__badge' }, 'Consultando…'),
      el('div', { class: 'estudo__texto' }, 'Só um instante — preparando a resposta…'),
    );
    const rastro = el('div', { class: 'estudo__badge', style: { marginTop: '10px' } });
    const campoTexto = el('textarea', { id: 'pergunta-estudo', rows: '2' }, perguntaPadrao);

    const botaoPerguntar = el('button', {
      class: 'btn btn--filled btn--full',
      type: 'button',
      onclick: async (evento) => {
        const pergunta = campoTexto.value || perguntaPadrao;
        evento.target.disabled = true;
        evento.target.textContent = 'Consultando…';
        const resposta = await enviarRequisicaoEstudo({
          pergunta,
          contexto: `${referencia} — ${versiculo.texto}`,
          // Textos para o USUÁRIO: nada de nome de chave, modelo ou “failover”
          // (isso tudo aparece em Ajustes → Configurações técnicas → chaves/log).
          onTentativa: ({ tipo }) => {
            const texto =
              tipo === 'tentando' ? '⏳ Consultando…'
                : tipo === 'repetindo' ? '🔁 Tentando mais uma vez…'
                  : tipo === 'sucesso' ? '✅ Pronto'
                    : '⌛ Tentando outra opção…';
            rastro.textContent = texto;
            rastro.dataset.ativo = String(tipo === 'sucesso');
          },
        });
        const detalhe =
          resposta.origem === 'cache'
            ? 'Resposta salva no aparelho'
            : resposta.origem === 'offline'
              ? 'Resposta feita no aparelho'
              : `Respondido em ${(Math.max(resposta.ms, 0) / 1000).toFixed(1).replace('.', ',')} s`;
        estado.replaceChildren(
          el('span', { class: 'estudo__badge' }, detalhe),
          el('div', { class: 'estudo__texto', html: markdownSimples(resposta.resposta) }),
        );
        rastro.textContent = resposta.origem === 'offline'
          ? 'Sem conexão agora — resposta gerada no aparelho.'
          : '';
        evento.target.disabled = false;
        evento.target.textContent = 'Perguntar de novo';
      },
    }, 'Perguntar');

    corpo.append(
      estado,
      rastro,
      el('div', { class: 'campo', style: { marginTop: '12px' } },
        el('label', { for: 'pergunta-estudo' }, 'Ajuste a pergunta (opcional)'),
        campoTexto,
        botaoPerguntar,
      ),
    );
  }

  // ------------------------------------------------------------- linha “Cor”
  /** Paleta de marcação: pinta o versículo (favorito com cor). */
  function linhaDeCores(versiculo, referencia) {
    const atual = corDoVersiculo?.(Number(versiculo.id)) || null;
    const aplicar = async (cor) => {
      try {
        await onMarcarCor?.({ versiculo, referencia, cor });
        renderizarConteudo(); // atualiza destaques da linha e o estado do ★
      } catch (erro) {
        toast(`Não foi possível aplicar a cor: ${erro?.message || erro}`, 'erro');
      }
    };

    return el('div', { class: 'cores-linha', role: 'group', 'aria-label': 'Cor do versículo' },
      el('span', { class: 'cores-linha__rotulo' }, 'Cor'),
      ...CORES.map(([chave, nome]) =>
        el('button', {
          class: 'cor-op',
          type: 'button',
          title: nome,
          'aria-label': `Marcar com ${nome.toLowerCase()}`,
          dataset: { cor: chave, ativo: String(atual === chave) },
          onclick: () => aplicar(chave),
        }),
      ),
      el('button', {
        class: 'cor-op cor-op--limpar',
        type: 'button',
        title: 'Remover marcação',
        'aria-label': 'Remover marcação',
        dataset: { ativo: String(!atual) },
        onclick: () => aplicar(null),
      }, '✕'),
    );
  }

  // ----------------------------------------------------------------- helpers
  function mostrarCarregando(texto) {
    limpar(corpo);
    corpo.append(el('p', { class: 'item-lista__meta' }, texto));
  }

  function botaoAcao(icone, rotulo, executar) {
    const botao = el('button', { class: 'acao', type: 'button' },
      el('span', { class: 'acao__icone', 'aria-hidden': 'true' }, icone),
      el('span', { class: 'acao__rotulo' }, rotulo),
    );
    botao.addEventListener('click', () => executar(botao));
    return botao;
  }

  return {
    abrir,
    fechar,
    estaAberto,
    /** Volta de uma sub-tela para as opções (usado pelo “voltar”). */
    voltarUmaCamada,
    /** Re-arma a entrada da gaveta no histórico (o sistema consumiu a anterior). */
    empilharEntradaNoHistorico,
    anexarAcoesExtras: (acoes) => {
      acoesExtras = Array.isArray(acoes) ? acoes : [];
    },
    usuarioAnonimo: getUserId(),
  };
}
