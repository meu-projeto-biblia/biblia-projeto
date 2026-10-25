/**
 * ============================================================================
 *  BottomSheet.js — gaveta inferior acionada ao tocar no versículo (Etapa 6)
 *
 *  Ações do versículo: ★ Favoritar (UUID local) · ✝ Palavra (linha do tempo) ·
 *  ✨ Estudar (aiService com failover) ·
 *  ⚖ Similaridade (Textus Receptus / pg_trgm) · 🔗 Referências · ⧉ Copiar
 *  + linha “Cor”: marca o versículo (favorito com cor — paleta do schema).
 *  Título de perícope: a gaveta abre só com “✝ Palavra” (o título vira uma
 *  Palavra própria, ancorada no versículo onde ele começa).
 *
 *  ---------------------------------------------------------------------------
 *  QUEM FAZ O QUÊ (a regra que evita “consertar um e quebrar o outro”)
 *
 *  • ✕ do cabeçalho · “‹” da barra do app · botão físico do Android ·
 *    arrastar para baixo
 *      → PASSO A PASSO: sub-tela → opções → fecha → (o histórico segue sozinho).
 *        O arrasto pode começar no cabeçalho ou no corpo; se o corpo estiver
 *        rolado, o primeiro gesto rola para cima e só o próximo (no topo) fecha.
 *  • toque no fundo · Esc (dispensar)
 *      → FECHAR de uma vez, mesmo numa sub-tela.
 *  • Clique numa referência/passagem que NAVEGA
 *      → fecha e vai para o destino; a rota nova SUBSTITUI a entrada da gaveta,
 *        então o “voltar” cai no capítulo de onde a pessoa clicou.
 *
 *  A decisão (quem pediu: a gaveta ou a pessoa?) mora em
 *  `src/utils/gavetaEstado.js`, com testes — este arquivo só desenha e chama.
 * ============================================================================
 */
import { el, limpar, markdownSimples, toast } from '../utils/dom.js';
import { copiarTexto, citarVersiculo } from '../utils/clipboard.js';
import {
  alternarFavorito,
  buscarSimilares,
  buscarSimilaresLocal,
  buscarTextus,
  buscarReferencias,
  listarFavoritos,
  alternarPalavra,
  alternarPalavraTitulo,
  palavraDeHoje,
} from '../services/bibliaService.js';
import { enviarRequisicaoEstudo } from '../services/aiService.js';
import { getPrefs, getUserId, setPref } from '../utils/device.js';
import { criarEstadoDaGaveta } from '../utils/gavetaEstado.js';

/** Paleta aceita pelo schema (`favoritos.cor`). */
const CORES = [
  ['amarelo', 'Amarelo'],
  ['verde', 'Verde'],
  ['azul', 'Azul'],
  ['rosa', 'Rosa'],
  ['roxo', 'Roxo'],
];

/**
 * Ordem dos botões da gaveta — preferência DO APARELHO (não vai para o banco).
 * Fica em `prefs` porque é só aparência: cada pessoa arruma do seu jeito.
 */
const PREF_ORDEM_ACOES = 'ordemAcoesGaveta';
const TOQUE_LONGO_MS = 420; // segurar sem mover = entra no modo “arrastar”
const TOLERANCIA_MOVIMENTO = 8; // px: antes disso o toque cancela (era rolagem)

/**
 * Cria a gaveta (marcação já existente no index.html) e liga os comportamentos.
 * @param {{
 *   voltarNoHistorico?: Function,
 *   onAbrirVersiculo?: Function, onMarcarCor?: Function,
 *   onFavoritoMudou?: Function, onPalavraSalva?: Function,
 *   corDoVersiculo?: Function
 * }} opcoes
 *   `voltarNoHistorico` é o caminho SEGURO de voltar que o main.js injeta: ele
 *   recusa a volta quando a trilha do app já acabou (um `history.back()` ali é
 *   o que FECHA o app no Android). Sem ele, a gaveta fecha direto — nunca pede
 *   uma volta que poderia sair do app.
 * @returns {{
 *   abrir: Function, fechar: Function, estaAberto: Function,
 *   voltarParaOpcoes: Function, fecharPeloSistema: Function,
 *   anexarAcoesExtras: Function, usuarioAnonimo: string
 * }}
 */
/** Pinta o botão “✝ Palavra” conforme o estado (Salva ⇄ Palavra) — inclusive no estado inicial. */
function marcarPalavra(botao, salva) {
  botao.dataset.ativo = String(salva);
  const rotulo = botao.querySelector('.acao__rotulo');
  if (rotulo) rotulo.textContent = salva ? 'Salva' : 'Palavra';
}

export function criarBottomSheet({
  voltarNoHistorico,
  onAbrirVersiculo,
  onMarcarCor,
  onFavoritoMudou,
  onPalavraSalva,
  corDoVersiculo,
} = {}) {
  /** Pedido de volta pelo caminho seguro (ver o JSDoc da fábrica). */
  const pedirVoltaSegura = ({ aoAcabar } = {}) => {
    if (typeof voltarNoHistorico === 'function') return voltarNoHistorico({ aoAcabar });
    if (typeof aoAcabar === 'function') aoAcabar();
    return false;
  };
  const sheet = document.getElementById('bottom-sheet');
  const backdrop = document.getElementById('sheet-backdrop');
  const corpo = document.getElementById('sheet-body');
  const titulo = document.getElementById('sheet-title');
  const subtitulo = document.getElementById('sheet-subtitle');
  const btnFechar = document.getElementById('sheet-close');

  let contexto = null; // { versiculo, referencia }
  let acoesExtras = [];
  let entradaNoHistorico = false; // a gaveta tem 1 entrada no histórico? (para o voltar do sistema)
  const gaveta = criarEstadoDaGaveta(); // aberta? nas opções ou numa sub-tela? (com testes)

  // ------------------------------------------------------------ abrir / fechar
  /**
   * Abre a gaveta para um versículo — ou para um TÍTULO de perícope
   * (`tipo: 'titulo'`, com a única ação de salvar como Palavra).
   * Por quê empilha entrada no histórico: sem ela, o “voltar” do Android sairia
   * do app em vez de fechar a gaveta (bug antigo, item 36 do README).
   * Por quê `gaveta.abrir()` sempre zera a vista: a gaveta reabre nas OPÇÕES —
   * ninguém quer cair no meio das referências do versículo anterior.
   */
  function abrir({ versiculo, referencia, tipo = 'versiculo' }) {
    contexto = { versiculo, referencia, tipo };
    if (tipo === 'titulo') {
      // O título em si vira o cabeçalho da gaveta; a referência (versículo onde
      // ele começa) fica embaixo, pequena.
      titulo.textContent = versiculo?.titulo_subtitulo || 'Título';
      subtitulo.textContent = `Título · ${referencia || ''}`;
    } else {
      titulo.textContent = referencia || 'Versículo';
      const texto = versiculo?.texto || '';
      subtitulo.textContent = texto.slice(0, 90) + (texto.length > 90 ? '…' : '');
    }
    backdrop.hidden = false;
    sheet.hidden = false;
    requestAnimationFrame(() => {
      backdrop.dataset.aberto = 'true';
      sheet.dataset.aberto = 'true';
    });
    document.body.style.overflow = 'hidden';

    empilharEntradaNoHistorico();
    gaveta.abrir();
    gestoDeArrasto = null;
    ignorarProximoClique = false;
    if (timerIgnorarClique) {
      clearTimeout(timerIgnorarClique);
      timerIgnorarClique = null;
    }
    sheet.dataset.arrastando = 'false';
    sheet.dataset.desloc = '0';
    sheet.dataset.reordenando = 'false';
    sheet.style.transform = '';
    renderizarConteudo();
  }

  /**
   * Pede o fechamento DIRETO da gaveta (toque no fundo, Esc e links que
   * navegam para outra rota).
   * O ✕, o “‹”, o botão do Android e o arrastar para baixo usam
   * `voltarUmPasso()` — que numa sub-tela devolve as opções antes de fechar.
   *
   * Por quê passa pelo histórico em vez de só esconder: o popstate confirma a
   * volta e a trilha fica limpa (sem entrada fantasma que “engole” um toque).
   * E a volta vai pelo `voltarNoHistorico` injetado — NUNCA um `history.back()`
   * cru: no fim da trilha é isso que FECHA o app no Android (item 76).
   *
   * @param {{ viaHistorico?: boolean, semVoltarNoHistorico?: boolean }} opcoes
   *   viaHistorico=true          → quem fechou foi o popstate (não mexe em nada).
   *   semVoltarNoHistorico=true  → a entrada já foi usada pela própria navegação
   *     (clique numa referência que troca de capítulo: a rota SUBSTITUI a
   *     entrada da gaveta). Pedir `history.back()` aqui desalinhava tela e
   *     histórico — era o bug de “voltar cai na tela inicial”.
   */
  function fechar({ viaHistorico = false, semVoltarNoHistorico = false } = {}) {
    if (!gaveta.estaAberta()) return; // já fechou (ou está fechando): ignora
    if (viaHistorico || semVoltarNoHistorico || !entradaNoHistorico) {
      fecharDeFato();
      return;
    }
    // Gesto de fechar: pede a volta UMA vez; toques repetidos são ignorados
    // (duas voltas seguidas consumiriam o capítulo de trás junto). A volta vai
    // pelo caminho SEGURO: com a trilha do app já no fim, fecha direto em vez
    // de pedir uma volta que o sistema usaria para FECHAR o app (item 76).
    if (!gaveta.pedirFechamento()) return;
    pedirVoltaSegura({ aoAcabar: fecharDeFato });
  }

  /**
   * Esconde a gaveta de fato (parte comum de TODO fechamento, venha de onde vier).
   * Por quê separado: o fechamento tem dois caminhos (imediato ou via popstate) e
   * os dois precisam deixar o mesmo estado final — entrada solta, estado limpo.
   */
  function fecharDeFato() {
    gaveta.marcarFechada();
    entradaNoHistorico = false;
    gestoDeArrasto = null;
    sheet.dataset.reordenando = 'false';
    sheet.dataset.arrastando = 'false';
    sheet.dataset.desloc = '0';
    backdrop.dataset.aberto = 'false';
    sheet.dataset.aberto = 'false';
    document.body.style.overflow = '';
    setTimeout(() => {
      backdrop.hidden = true;
      sheet.hidden = true;
      sheet.style.transform = '';
    }, 240);
  }

  /** A gaveta está aberta? (usado pela navegação para saber se ela participa do “voltar”). */
  const estaAberto = () => gaveta.estaAberta();

  /** Garante (uma vez) a entrada da gaveta no histórico (ver `abrir`). */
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
   * Um passo de “voltar” com a gaveta aberta — usado pelo ✕ do cabeçalho, pelo
   * “‹” da barra, pelo botão do Android E pelo arrastar para baixo (todos andam
   * juntos de propósito, é o que a pessoa espera):
   *   • numa sub-tela (Referências/Similaridade/Estudar) → devolve as OPÇÕES,
   *     sem tocar no histórico (a entrada da gaveta continua onde está);
   *   • nas opções → FECHA a gaveta e a pessoa SEGUE NO CAPÍTULO.
   * @returns {boolean} true quando tratou o toque (a navegação para aqui);
   *   false quando não havia o que fazer (gaveta já fechada).
   */
  function voltarUmPasso() {
    const passo = gaveta.pedirVoltar();
    if (passo === 'ignorado') return gaveta.estaAberta(); // fechamento a caminho: não segue
    if (passo === 'voltar-as-opcoes') {
      renderizarConteudo(); // volta para a grade de ações + linha “Cor”
      return true;
    }
    // 'fechar': pede a volta ao histórico (o popstate conclui o fechamento) — ou
    // fecha direto, quando a entrada da gaveta não existe mais ou quando a
    // trilha do app já acabou (aí a volta FECHARIA o app; item 76).
    if (entradaNoHistorico) pedirVoltaSegura({ aoAcabar: fecharDeFato });
    else fecharDeFato();
    return true;
  }

  /**
   * Chegou um `popstate`: o histórico JÁ consumiu a entrada da gaveta.
   * Por quê existe: o resultado depende de QUEM pediu a volta —
   *   • a própria gaveta (fundo/Esc ou passo final do ✕/“‹”/arrasto) → FECHA;
   *   • a pessoa (botão do Android) numa sub-tela → devolve as OPÇÕES e RE-ARMA
   *     a entrada (sem isso, o próximo “voltar” sairia da tela em vez de fechar).
   * @returns {boolean} true quando a gaveta tratou (a navegação não repinta a rota).
   */
  function fecharPeloSistema() {
    // O sistema JÁ consumiu a entrada da gaveta: o registro local acompanha —
    // é o que permite re-armar de verdade na volta passo-a-passo (senão a
    // gaveta acharia que ainda tem entrada para desfazer e o 2º “voltar”
    // sairia da tela em vez de fechar).
    entradaNoHistorico = false;
    const acao = gaveta.consumirPop();
    if (acao === 'nada') return false;
    if (acao === 'voltar-as-opcoes') {
      renderizarConteudo();
      empilharEntradaNoHistorico();
      return true;
    }
    fecharDeFato();
    return true;
  }

  // ✕ do cabeçalho: ANDA UM PASSO (sub-tela → opções; opções → fecha) — igual ao
  // “‹”, ao Android e ao arrastar. Fechar de uma vez só pelo fundo/Esc.
  btnFechar?.addEventListener('click', () => voltarUmPasso());
  backdrop?.addEventListener('click', () => fechar());
  document.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape' && estaAberto()) fechar();
  });

  // ------------------------------------------- arrastar para baixo (passo a passo)
  //
  // O gesto pode começar no cabeçalho ou no corpo. Ele só vira “arrasto da
  // gaveta” quando:
  //   • é vertical para baixo;
  //   • o corpo está no TOPO (senão o primeiro gesto é rolagem do conteúdo);
  //   • não é um campo de texto nem o modo de reordenar os botões.
  //
  // Ao passar do limite, faz o MESMO que o ✕/“‹”/Android: numa sub-tela volta
  // para as opções; nas opções fecha a gaveta. Assim cada gesto fecha UMA
  // camada, nunca duas de uma vez.
  let gestoDeArrasto = null;
  let ignorarProximoClique = false;
  let timerIgnorarClique = null;

  function podeComecarArrasto(evento) {
    if (!gaveta.estaAberta() || evento.touches.length !== 1) return false;
    if (sheet.dataset.reordenando === 'true' || gestoDeArrasto?.arrastando) return false;
    // Campo de texto: o gesto pertence à seleção/rolagem do próprio campo.
    if (evento.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return false;
    return true;
  }

  function comecarArrasto(evento) {
    if (!podeComecarArrasto(evento)) return;
    const toque = evento.touches[0];
    const noCorpo = corpo.contains(evento.target);
    // Corpo já rolado: deixa o gesto rolar para cima; o fechamento vem depois.
    if (noCorpo && corpo.scrollTop > 0) return;
    gestoDeArrasto = {
      inicioY: toque.clientY,
      inicioX: toque.clientX,
      noCorpo,
      arrastando: false,
      ignorar: false,
    };
  }

  function moverArrasto(evento) {
    const gesto = gestoDeArrasto;
    if (!gesto || evento.touches.length !== 1) return;
    const toque = evento.touches[0];
    const dy = toque.clientY - gesto.inicioY;
    const dx = toque.clientX - gesto.inicioX;

    if (!gesto.arrastando) {
      if (gesto.ignorar) return;
      // Para cima ou horizontal: é rolagem/navegação normal do conteúdo.
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) {
        gesto.ignorar = true;
        return;
      }
      if (Math.abs(dy) < 8) return;
      // A rolagem começou antes de o dedo descer o suficiente.
      if (gesto.noCorpo && corpo.scrollTop > 0) {
        gesto.ignorar = true;
        return;
      }
      // Toque longo nos botões: quem manda no gesto é a reordenação.
      if (sheet.dataset.reordenando === 'true') {
        gesto.ignorar = true;
        return;
      }
      gesto.arrastando = true;
      sheet.dataset.arrastando = 'true';
      sheet.dataset.desloc = '0';
    }

    // Só a partir daqui o gesto é nosso: impede a rolagem nativa de “roubar”
    // o arrasto e mantém a folha colada no dedo.
    evento.preventDefault();
    const delta = Math.max(0, dy);
    sheet.dataset.desloc = String(delta);
    sheet.style.transform = `translateY(${delta}px)`;
  }

  function terminarArrasto({ cancelado = false } = {}) {
    const gesto = gestoDeArrasto;
    gestoDeArrasto = null;
    if (!gesto) return;

    const arrastou = gesto.arrastando;
    const deslocamento = Number(sheet.dataset.desloc || '0');
    sheet.dataset.arrastando = 'false';
    sheet.dataset.desloc = '0';

    if (!arrastou) {
      sheet.style.transform = '';
      return;
    }

    // Um arrasto não deve “clicar” no botão que estava embaixo do dedo.
    if (timerIgnorarClique) clearTimeout(timerIgnorarClique);
    ignorarProximoClique = true;
    timerIgnorarClique = setTimeout(() => {
      ignorarProximoClique = false;
      timerIgnorarClique = null;
    }, 300);

    const altura = sheet.getBoundingClientRect().height || 1;
    const passou = !cancelado && deslocamento > Math.max(64, altura * 0.2);
    if (!passou) {
      sheet.style.transform = ''; // volta para o lugar
      return;
    }

    if (gaveta.vista() === 'sub') {
      // Fecha SÓ a sub-tela: a folha sobe de novo já com as opções.
      sheet.style.transform = '';
      voltarUmPasso();
      return;
    }

    // Nas opções, fecha a gaveta pelo mesmo caminho seguro do ✕/“‹”.
    // O translate abaixo já inicia a animação de saída; o popstate conclui.
    sheet.style.transform = 'translateY(100%)';
    voltarUmPasso();
  }

  sheet?.addEventListener('touchstart', comecarArrasto, { passive: true });
  sheet?.addEventListener('touchmove', moverArrasto, { passive: false });
  sheet?.addEventListener('touchend', () => terminarArrasto(), { passive: true });
  sheet?.addEventListener('touchcancel', () => terminarArrasto({ cancelado: true }), { passive: true });
  sheet?.addEventListener('click', (evento) => {
    if (!ignorarProximoClique) return;
    if (timerIgnorarClique) {
      clearTimeout(timerIgnorarClique);
      timerIgnorarClique = null;
    }
    ignorarProximoClique = false;
    evento.preventDefault();
    evento.stopPropagation();
  }, true);

  // ---------------------------------------------------------------- conteúdo
  function renderizarConteudo() {
    gaveta.mostrarAcoes(); // desenhar o conteúdo padrão = estar nas OPÇÕES
    limpar(corpo);
    const { versiculo, referencia, tipo } = contexto || {};
    if (!versiculo) return;

    const grade = el('div', { class: 'acoes-grade' });

    // Título de perícope: a única ação é salvá-lo como Palavra. Favoritar,
    // estudar, similaridade e copiar continuam sendo do VERSÍCULO (o título
    // não é um versículo) — por isso a gaveta do título é enxuta.
    if (tipo === 'titulo') {
      const botaoPalavra = botaoAcao('✝', 'Palavra', async (botao) => {
        try {
          const resultado = await alternarPalavraTitulo(versiculo, referencia);
          marcarPalavra(botao, resultado.salva);
          onPalavraSalva?.(resultado);
          toast(
            resultado.salva
              ? `Título salvo como Palavra · ${referencia}`
              : `Título removido das Palavras · ${referencia}`,
            resultado.salva ? 'ok' : 'info',
          );
        } catch (erro) {
          toast(`Não foi possível salvar a Palavra: ${erro?.message || erro}`, 'erro');
        }
      });
      grade.append(botaoPalavra);
      // Estado inicial: o título já salvo hoje nasce com o botão “Salva”.
      palavraDeHoje(versiculo.id, 'titulo')
        .then((registro) => {
          if (registro) marcarPalavra(botaoPalavra, true);
        })
        .catch(() => null);
      corpo.append(grade);
      return;
    }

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
      }, 'favoritar'),
    );

    // ✝ Palavra — salva/REMOVE o versículo na linha do tempo (data + texto).
    // Regra do dono: uma por versículo POR DIA — clicar de novo REMOVE.
    const botaoPalavra = botaoAcao('✝', 'Palavra', async (botao) => {
      try {
        const resultado = await alternarPalavra(versiculo, referencia);
        marcarPalavra(botao, resultado.salva);
        onPalavraSalva?.(resultado);
        toast(
          resultado.salva ? `Palavra salva · ${referencia}` : `Palavra removida · ${referencia}`,
          resultado.salva ? 'ok' : 'info',
        );
      } catch (erro) {
        toast(`Não foi possível salvar a Palavra: ${erro?.message || erro}`, 'erro');
      }
    }, 'palavra');
    grade.append(botaoPalavra);
    // Estado inicial: se a Palavra de hoje já existe, o botão já nasce “Salva”.
    palavraDeHoje(versiculo.id)
      .then((registro) => {
        if (registro) marcarPalavra(botaoPalavra, true);
      })
      .catch(() => null);

    // ✨ Estudar — IA com rotação de chaves e failover automático
    grade.append(botaoAcao('✨', 'Estudar', () => abrirEstudo(versiculo, referencia), 'estudar'));

    // ⚖ Similaridade — Textus Receptus + passagens paralelas (pg_trgm local/RPC)
    // Por quê em ETAPAS: a busca de passagens depende da rede (~1 s — mais no
    // celular) e esperar por ela deixava a gaveta parada em “Buscando…”. Agora a
    // tela abre imediatamente: (1) o Textus aparece assim que chega; (2) as
    // passagens do APARELHO aparecem na hora e, quando o servidor responde, a
    // lista é trocada pela versão online (mais completa) — nada segura nada.
    grade.append(
      botaoAcao('⚖', 'Similaridade', () => {
        limpar(corpo);
        gaveta.mostrarSubTela(); // sub-tela: o “voltar” devolve as opções antes de fechar
        // A grade de opções é a tela ANTERIOR: não deve ficar empilhada aqui.
        // O “voltar” (✕/arrastar/Android) é que a traz de novo.

        const blocoTextus = el('div', { class: 'painel', style: { marginBottom: '12px' } });
        const seloSimilares = el('span', {}, 'procurando…');
        const listaSimilares = el('div', { class: 'lista' },
          el('p', { class: 'vazio' }, 'Procurando…'),
        );
        corpo.append(
          blocoTextus,
          el('div', { class: 'section-title' },
            el('h2', {}, 'Passagens semelhantes'),
            seloSimilares,
          ),
          el('p', { class: 'item-lista__meta', style: { margin: '0 0 10px' } },
            'Semelhança de texto entre versículos desta edição (ARC). O original aparece acima: hebraico no Antigo Testamento e Textus Receptus no Novo.'),
          listaSimilares,
        );

        // 1) Original do versículo: Textus Receptus (grego) no Novo Testamento e
        //    hebraico no Antigo — os DOIS vivem na mesma tabela e vêm pelo mesmo
        //    caminho, então não há mais “só o NT tem”.
        buscarTextus({
          livro_id: versiculo.livro_id,
          capitulo: versiculo.capitulo,
          numero: versiculo.numero,
          texto: versiculo.texto,
        })
          .then((textus) => desenharTextus(blocoTextus, textus, versiculo))
          .catch(() => desenharTextus(blocoTextus, null, versiculo));

        // 2) Passagens semelhantes: aparelho primeiro (instantâneo), servidor depois.
        buscarSimilaresLocal(versiculo, { limite: 8 })
          .then((local) => {
            if (!listaSimilares.isConnected) return; // a gaveta já mudou de tela
            desenharSimilares(listaSimilares, seloSimilares, local, 'no aparelho');
          })
          .catch(() => null)
          .finally(() => {
            buscarSimilares(versiculo, { limite: 8 })
              .then((online) => {
                if (!listaSimilares.isConnected) return; // a gaveta já mudou de tela
                if (online.origem !== 'supabase') return; // a lista local já está boa
                desenharSimilares(listaSimilares, seloSimilares, online, 'online');
              })
              .catch(() => null);
          });
      }, 'similaridade'),
    );

    // 🔗 Referências cruzadas (tabela `referencias`)
    grade.append(
      botaoAcao('🔗', 'Referências', async () => {
        mostrarCarregando('Carregando referências cruzadas…');
        const { referencias, origem } = await buscarReferencias(versiculo.id);
        limpar(corpo);
        gaveta.mostrarSubTela(); // sub-tela: o “voltar” devolve as opções antes de fechar
        // Também sem a grade de opções: ela é a tela anterior, não o conteúdo
        // desta sub-tela (o “voltar” a reconstrói).
        corpo.append(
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
      }, 'referencias'),
    );

    // ⧉ Copiar — Clipboard API com fallback execCommand
    grade.append(
      botaoAcao('⧉', 'Copiar', async (botao) => {
        const ok = await copiarTexto(citarVersiculo(versiculo, referencia));
        botao.dataset.ativo = String(ok);
        toast(ok ? 'Versículo copiado' : 'Não foi possível copiar', ok ? 'ok' : 'erro');
      }, 'copiar'),
    );

    // Ações extras injetadas pelo app (ex.: “abrir capítulo”, “marcar lido”)
    acoesExtras.forEach((acao) =>
      grade.append(
        botaoAcao(acao.icone, acao.rotulo, acao.executar, acao.chave || `extra:${acao.rotulo}`),
      ),
    );

    // Ordem pessoal dos botões (definida por toque longo + arrastar) e o
    // gesto ligado já nesta grade — antes de ela ir para a tela.
    aplicarOrdemDasAcoes(grade);
    habilitarReordenacao(grade);

    // Grade de ações + linha “Cor” (a cor é gravada no favorito — schema aceita
    // amarelo/verde/azul/rosa/roxo — e o versículo fica marcado na leitura).
    const base = el('div', {}, grade, linhaDeCores(versiculo, referencia));
    corpo.append(base);

    // Estado inicial do botão Favoritar (leitura no IndexedDB, sem travar a UI)
    listarFavoritos()
      .then((favoritos) => {
        const marcado = favoritos.some((f) => Number(f.versiculo_id) === Number(versiculo.id));
        sheet.dataset.favorito = marcado ? '1' : '0';
        const botao = corpo.querySelector('.acao[data-acao="favoritar"]');
        if (botao) {
          botao.dataset.ativo = String(marcado);
          const rotulo = botao.querySelector('.acao__rotulo');
          if (rotulo) rotulo.textContent = marcado ? 'Favoritado' : 'Favoritar';
        }
      })
      .catch(() => null);
  }

  // ------------------------------------------------------------------ estudar
  /**
   * Painel de estudo (IA): dispara a consulta com a pergunta PADRÃO já ao abrir
   * (pedido do dono — nada de tela “Consultando…” que não consulta) e mantém o
   * campo + “Perguntar” só para quem quiser ajustar a pergunta e pedir de novo.
   * O rastro em linguagem simples mostra o progresso REAL (⏳/🔁/✅): a resposta
   * pode passar por tentativas e quem lê não precisa ver nome de chave, modelo
   * ou “failover” — esses detalhes ficam em Ajustes → Configurações técnicas.
   */
  async function abrirEstudo(versiculo, referencia) {
    const perguntaPadrao = `Explique ${referencia} em profundidade, destacando contexto e aplicação.`;
    limpar(corpo);
    gaveta.mostrarSubTela(); // sub-tela: o “voltar” devolve as opções antes de fechar

    // Só a resposta de verdade entra aqui — o progresso real fica no `rastro`.
    const estado = el('div', { class: 'estudo' });
    const rastro = el('div', { class: 'estudo__badge', style: { marginTop: '10px' } });
    const campoTexto = el('textarea', { id: 'pergunta-estudo', rows: '2' }, perguntaPadrao);

    // Caminho ÚNICO da consulta — usado pela pesquisa automática (ao abrir) e
    // pelo “Perguntar” (quando a pessoa ajusta a pergunta e pede de novo).
    const executar = async (pergunta) => {
      botaoPerguntar.disabled = true;
      const resposta = await enviarRequisicaoEstudo({
        pergunta,
        contexto: `${referencia} — ${versiculo.texto}`,
        // Textos para o USUÁRIO: nada de nome de chave, modelo ou “failover”
        // (isso tudo aparece em Ajustes → Configurações técnicas → chaves/log).
        onTentativa: ({ tipo }) => {
          const texto =
            tipo === 'tentando' ? '⏳ Consultando…'
              : tipo === 'repetindo' ? '🔁 Tentando mais uma vez…'
                : tipo === 'refazendo' ? '✍️ Finalizando a resposta…'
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
      const blocos = [
        el('span', { class: 'estudo__badge' }, detalhe),
        el('div', { class: 'estudo__texto', html: markdownSimples(resposta.resposta) }),
      ];
      if (resposta.incompleta) {
        blocos.push(
          el('p', { class: 'estudo__aviso' },
            '⚠️ A resposta chegou ao limite do provedor e pode estar incompleta. '
            + 'Toque em “Perguntar” para gerar de novo.'),
        );
      }
      estado.replaceChildren(...blocos);
      rastro.textContent = resposta.origem === 'offline'
        ? 'Sem conexão agora — resposta gerada no aparelho.'
        : '';
      botaoPerguntar.disabled = false;
    };

    const botaoPerguntar = el('button', {
      class: 'btn btn--filled btn--full',
      type: 'button',
      onclick: () => executar(campoTexto.value || perguntaPadrao),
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

    // Tocar em “Estudar” já pesquisa — o “Perguntar” fica para ajustes.
    await executar(perguntaPadrao);
  }

  // ------------------------------------------------------------- linha “Cor”
  /**
   * Paleta de marcação do versículo.
   * Por quê a cor vive no FAVORITO: o schema guarda `favoritos.cor` — marcar uma
   * cor cria/atualiza o favorito (e o ✕ da linha remove a marcação).
   */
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

  // ------------------------------------------------- similares (etapas da tela)
  /**
   * Desenha o bloco “Textus Receptus × ARC”.
   *
   * Por quê separado: a Similaridade pinta ESTE bloco sozinho, assim que a
   * consulta do Textus responde (é uma linha só, rápida) — o resto da tela não
   * espera por ela, e vice-versa.
   *
   * ⚠️ Cuidado ao mexer: os filhos condicionais vão numa LISTA que passa por
   * `.filter(Boolean)` antes do `append`. `Element.append(null)` vira o TEXTO
   * “null” na tela (o `el()` filtra, o `append` cru não) — foi assim que
   * apareceram vários “null” no Antigo Testamento, que não tem Textus.
   */
  function desenharTextus(alvo, resultado, versiculo) {
    const tr = resultado?.textus || null;
    const strong = tr?.strong_codes || [];
    // Antigo Testamento (livros 1..39) usa o ORIGINAL HEBRAICO; o Novo usa o
    // Textus Receptus (grego). Os dois vêm da mesma tabela/caminho — o que muda
    // é o título e a legenda (não há leitura em português fiel ao hebraico, então
    // a comparação “% em comum” só aparece no Novo Testamento).
    const doAntigoTestamento = Number(versiculo?.livro_id) < 40;

    const partes = [
      el('p', { class: 'painel__titulo' },
        doAntigoTestamento ? 'Original hebraico × ARC' : 'Textus Receptus × ARC'),

      // Só quando o versículo não tem original cadastrado (raro: a base cobre
      // todo o Antigo e todo o Novo Testamento).
      !tr
        ? el('p', { class: 'item-lista__meta' },
          doAntigoTestamento
            ? 'Original hebraico não cadastrado para este versículo.'
            : 'Textus Receptus não cadastrado para este versículo.')
        : null,

      // 1) o que o original diz, em português (leitura fiel) — só no NT, onde
      //    existe tradução humana confiável (gerada por IA foi reprovada).
      tr?.traducao_literal
        ? el('p', { class: 'item-lista__ref' }, 'Como o Textus diz (em português)')
        : null,
      tr?.traducao_literal
        ? el('p', { class: 'item-lista__texto' }, `“${tr.traducao_literal}”`)
        : null,
      tr && doAntigoTestamento
        ? el('p', { class: 'item-lista__meta' },
          'Leitura em português do hebraico não está disponível — abaixo vão o texto original, a transliteração e os códigos Strong.')
        : null,

      // 2) o que está na edição que a pessoa está lendo (aparece sempre)
      el('p', { class: 'item-lista__ref' }, 'Como está nesta edição (ARC)'),
      el('p', { class: 'item-lista__texto' }, `“${versiculo.texto}”`),

      // 3) a diferença entre os dois (só quando há o texto em português)
      resultado?.diferenca != null
        ? el('p', {
          class: 'item-lista__meta',
          title: 'Palavras de conteúdo iguais nos dois textos — sem contar “e”, “de”, “que”, acentos e flexões.',
        }, `Palavras em comum: ${100 - resultado.diferenca}%`)
        : null,
      resultado?.comparacao
        && (resultado.comparacao.soNaEdicao.length || resultado.comparacao.soNoTextus.length)
        ? el('p', { class: 'item-lista__meta' },
          'Palavras que mudam — '
          + `só na ARC: ${resultado.comparacao.soNaEdicao.slice(0, 6).join(', ') || '—'}`
          + ` · só no Textus: ${resultado.comparacao.soNoTextus.slice(0, 6).join(', ') || '—'}`)
        : null,

      // 4) o ORIGINAL, com legenda (hebraico ou grego + transliteração + Strong)
      tr?.texto_grego
        ? el('p', {
          // Hebraico lê da direita para a esquerda — sem `dir="rtl"` o trecho
          // aparece embaralhado.
          class: 'grego',
          dir: doAntigoTestamento ? 'rtl' : null,
          lang: doAntigoTestamento ? 'he' : null,
        }, tr.texto_grego)
        : null,
      tr?.transliteracao
        ? el('p', { class: 'item-lista__meta' },
          `${doAntigoTestamento ? 'Hebraico transliterado' : 'Grego transliterado'}: ${tr.transliteracao}`)
        : null,
      strong.length
        ? el('p', { class: 'item-lista__meta' },
            `Strong: ${strong.slice(0, 12).join(' · ')}`
            + `${strong.length > 12 ? ` … (+${strong.length - 12})` : ''}`)
        : null,
      tr?.variante ? el('p', { class: 'item-lista__meta' }, tr.variante) : null,
      tr?.fonte ? el('p', { class: 'item-lista__meta' }, tr.fonte) : null,
    ].filter(Boolean); // ← sem isto, o append escreve “null” na tela

    limpar(alvo);
    alvo.append(...partes);
  }

  /**
   * Desenha a lista de “Passagens semelhantes” + o selo de origem.
   * Por quê separado: a MESMA lista é pintada duas vezes — primeiro com o que
   * está no aparelho (instantâneo) e depois com o resultado do servidor (mais
   * completo). Num lugar só, os dois caminhos mostram a mesma coisa.
   */
  function desenharSimilares(alvo, selo, resultado, origemTexto) {
    selo.textContent = origemTexto;
    limpar(alvo);

    const itens = resultado?.resultados || [];
    if (!itens.length) {
      alvo.append(
        el('p', { class: 'vazio' },
          'Nenhuma passagem semelhante no conteúdo já baixado. Baixe mais livros ou conecte-se.'),
      );
      return;
    }

    itens.forEach((r) => {
      const item = el('button', { class: 'item-lista', type: 'button' },
        el('span', { class: 'item-lista__ref' },
          `${r.livro || ''} ${r.capitulo}:${r.versiculo ?? r.numero}`.trim()),
        el('span', { class: 'item-lista__texto' }, r.texto),
        el('span', { class: 'item-lista__meta' },
          `similaridade ${Math.round((r.similaridade || 0) * 100)}%`),
      );
      item.addEventListener('click', async () => {
        // Mesma regra das referências: navega PRIMEIRO; a rota nova substitui a
        // entrada da gaveta e o “voltar” volta para onde a pessoa lia.
        let navegou = false;
        try {
          navegou = (await onAbrirVersiculo?.(r)) === true;
        } catch {
          navegou = false; // erro ao abrir o destino: fecha a gaveta mesmo assim
        }
        fechar(navegou ? { semVoltarNoHistorico: true } : {});
      });
      alvo.append(item);
    });
  }

  // ----------------------------------------------------------------- helpers
  /**
   * Mostra “Carregando…” no lugar do conteúdo.
   * Por quê: dá resposta imediata ao toque — a consulta (rede/banco) pode demorar,
   * e sem isso a gaveta parecia travada.
   */
  function mostrarCarregando(texto) {
    limpar(corpo);
    corpo.append(el('p', { class: 'item-lista__meta' }, texto));
  }

  // ------------------------------------------------- ordem pessoal dos botões
  /** Lê a ordem salva no aparelho; tolera lixo/versões antigas. */
  function lerOrdemDasAcoes() {
    const ordem = getPrefs()?.[PREF_ORDEM_ACOES];
    return Array.isArray(ordem) ? ordem.filter((chave) => typeof chave === 'string') : [];
  }

  /** Aplica a ordem salva; botões novos (sem chave salva) ficam no fim. */
  function aplicarOrdemDasAcoes(grade) {
    const ordem = lerOrdemDasAcoes();
    if (!ordem.length) return;
    const posicao = new Map(ordem.map((chave, indice) => [chave, indice]));
    const posicaoDe = (botao) =>
      posicao.has(botao.dataset.acao) ? posicao.get(botao.dataset.acao) : Infinity;
    const botoes = [...grade.querySelectorAll('.acao')];
    botoes.sort((a, b) => {
      const pa = posicaoDe(a);
      const pb = posicaoDe(b);
      if (pa === pb) return 0; // sort estável: preserva a ordem de fábrica
      return pa < pb ? -1 : 1;
    });
    botoes.forEach((botao) => grade.append(botao));
  }

  /** Grava a ordem visível (só as chaves; nada de dados pessoais). */
  function salvarOrdemDasAcoes(grade) {
    const ordem = [...grade.querySelectorAll('.acao[data-acao]')]
      .map((botao) => botao.dataset.acao)
      .filter(Boolean);
    try {
      setPref(PREF_ORDEM_ACOES, ordem);
    } catch {
      // armazenamento indisponível (modo privado): vale só nesta sessão
    }
  }

  /** Liga “segurar e arrastar” em cada botão da grade. */
  function habilitarReordenacao(grade) {
    grade.querySelectorAll('.acao').forEach((botao) => {
      botao.addEventListener('pointerdown', (evento) => prepararToqueLongo(evento, botao, grade));
    });
  }

  /**
   * Toque longo → um clone flutuante segue o dedo, o botão vira um “encaixe” e
   * troca de posição quando o dedo cruza outro botão. Soltar salva a ordem.
   * Toque curto continua executando a ação normal — nada muda no resto.
   */
  function prepararToqueLongo(evento, botao, grade) {
    if (evento.button !== 0 || evento.isPrimary === false) return;
    if (gaveta.vista() !== 'acoes') return; // sub-telas mantêm o toque normal

    const inicioX = evento.clientX;
    const inicioY = evento.clientY;
    const pointerId = evento.pointerId;
    const ordemInicial = [...grade.querySelectorAll('.acao')];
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
      sheet.dataset.reordenando = 'false';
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
    };

    const finalizar = () => {
      arrastando = false;
      limpar();
      fantasma?.remove();
      fantasma = null;
      encaixe?.classList.remove('acao--encaixe');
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

      const alvo = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.acao');
      if (!alvo || alvo === encaixe || !grade.contains(alvo)) return;

      const area = alvo.getBoundingClientRect();
      const depois =
        ev.clientY > area.top + area.height / 2 ||
        (ev.clientY >= area.top &&
          ev.clientY <= area.bottom &&
          ev.clientX > area.left + area.width / 2);

      // Já está no lugar? (evita reinsertar e marcar “mudou” à toa)
      if (depois && alvo.nextElementSibling === encaixe) return;
      if (!depois && alvo.previousElementSibling === encaixe) return;

      grade.insertBefore(encaixe, depois ? alvo.nextElementSibling : alvo);
      mudou = true;
    };

    const iniciarArrasto = () => {
      if (
        gaveta.vista() !== 'acoes' ||
        !grade.isConnected ||
        !botao.isConnected ||
        gestoDeArrasto?.arrastando
      ) {
        limpar();
        return;
      }
      const area = botao.getBoundingClientRect();
      if (!area.width || !area.height) {
        limpar();
        return;
      }

      arrastando = true;
      sheet.dataset.reordenando = 'true';
      encaixe = botao;
      encaixe.classList.add('acao--encaixe');

      fantasma = botao.cloneNode(true);
      fantasma.classList.add('acao--fantasma');
      fantasma.classList.remove('acao--encaixe');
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

    const aoSoltar = (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (!arrastando) {
        limpar();
        return;
      }
      finalizar();
      if (mudou && grade.isConnected) {
        salvarOrdemDasAcoes(grade);
        toast('Ordem dos botões salva', 'ok', 1700);
      }
      mudou = false;
      // O “soltar” também gera click: bloqueia para não copiar/favoritar sem querer.
      const bloquearClique = (clique) => {
        clique.preventDefault();
        clique.stopPropagation();
      };
      document.addEventListener('click', bloquearClique, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', bloquearClique, true), 400);
    };

    const aoCancelar = (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (arrastando) {
        // O navegador tomou o gesto (rolagem): devolve a ordem de antes.
        if (grade.isConnected) ordemInicial.forEach((b) => grade.append(b));
      }
      finalizar();
    };

    timer = setTimeout(iniciarArrasto, TOQUE_LONGO_MS);
    window.addEventListener('pointermove', aoMover);
    window.addEventListener('pointerup', aoSoltar);
    window.addEventListener('pointercancel', aoCancelar);
    // Registrado JÁ no toque (não só no arrasto): o navegador sabe, desde o
    // começo do gesto, que pode cancelar a rolagem quando o arrasto começar.
    document.addEventListener('touchmove', bloquearRolagem, { passive: false });
  }

  /**
   * Cria um botão da grade de ações (ícone + rótulo + handler).
   * Por quê uma fábrica: as ações têm a mesma cara e o mesmo comportamento de
   * toque — assim ninguém esquece de ligar o clique nem de usar o rótulo certo.
   * `chave` é o nome estável usado para guardar a ordem escolhida pela pessoa.
   */
  function botaoAcao(icone, rotulo, executar, chave = '') {
    const botao = el('button', { class: 'acao', type: 'button' },
      el('span', { class: 'acao__icone', 'aria-hidden': 'true' }, icone),
      el('span', { class: 'acao__rotulo' }, rotulo),
    );
    if (chave) botao.dataset.acao = chave;
    botao.addEventListener('click', () => executar(botao));
    return botao;
  }

  return {
    abrir,
    fechar,
    estaAberto,
    /** Passo de “voltar” do ✕/“‹”: sub-tela → opções; opções → fecha. */
    voltarUmPasso,
    /** Trata o popstate: 📱 voltar do Android anda passo a passo; o fechamento pedido pela gaveta fecha. */
    fecharPeloSistema,
    anexarAcoesExtras: (acoes) => {
      acoesExtras = Array.isArray(acoes) ? acoes : [];
    },
    usuarioAnonimo: getUserId(),
  };
}
