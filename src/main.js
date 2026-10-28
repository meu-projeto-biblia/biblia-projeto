/**
 * ============================================================================
 *  main.js — integração geral do Projeto Bíblia (Etapa 6.2)
 *
 *  Integra: estado da Bíblia (IndexedDB/Supabase) · Modo Kindle · tipografia ·
 *  navegação por hash · swipe · gaveta inferior · download em lotes · PWA (SW).
 * ============================================================================
 */
import { renderHome } from './components/Home.js';
import { renderReader } from './components/Reader.js';
import { criarBottomSheet } from './components/BottomSheet.js';
import { criarPainelEdge } from './components/PainelEdge.js';
import {
  listarLivros,
  carregarCapitulo,
  listarTitulosDosCapitulos,
  prefetchVizinhos,
  buscarNoTexto,
  buscarReferencias,
  buscarReferenciasDoCapitulo,
  sincronizarFavoritos,
  registrarProgresso,
  listarFavoritos,
  alternarFavorito,
  definirCorDoVersiculo,
  listarPalavras,
  sincronizarPalavras,
  sincronizarProgresso,
} from './services/bibliaService.js';
import { listarProgresso, salvarProgresso, getMeta, textoPrecisaRevalidar, marcarTextoRevalidado } from './services/localDb.js';
import {
  iniciarDownload,
  estadoSalvo,
  verificarDownload,
  descreverEstado,
} from './utils/downloader.js';
import {
  registrarServiceWorker,
  swPronto,
  falarComSw,
  definirGuardaDeRecarga,
  aplicarRecargaAdiada,
  recargaAutomaticaJaFeita,
  marcarRecargaAutomatica,
} from './utils/registerSw.js';
import { criarGuardaDeSaida } from './utils/guardaSaida.js';
import { criarNavegacao } from './utils/historico.js';
import { ativarRailFlutuante } from './utils/railFlutuante.js';
import { aoMudarInstalacao, estaInstalado, podeInstalar, instalar, ehIOS } from './utils/install.js';
import { ativarPullRefresh } from './utils/pullRefresh.js';
import { renderGate } from './components/Gate.js';
import { abrirCodigoAcesso } from './components/CodigoAcesso.js';
import { verificarAcesso, temPainelLocal, autoAprovarSeAdmin, painelResumo, buscarChavesIA, acessoLembrado } from './services/gate.js';
import { validarCodigoAcesso, garantirCodigoAcesso } from './services/codigoAcesso.js';
import { listarChaves, adicionarChave, atualizarChave, removerChave, PROVEDORES } from './services/aiService.js';
import {
  getPrefs,
  setPref,
  getLastPosition,
  setLastPosition,
  getPosicaoDoCapitulo,
  salvarPosicaoDoCapitulo,
  aplicarIdentidadeLocalDoCodigo,
} from './utils/device.js';
import { el, limpar, definirTitulo, toast, numeroBr, formatarData } from './utils/dom.js';

const FONTE_MIN = 14;
const FONTE_MAX = 30;

/** Barra de fonte arrastável (criada no boot; reposicionada a cada render). */
let railFlutuante = null;
/** Painel Edge: substitui o cabeçalho e guarda a ordem pessoal das ações. */
let painelEdge = null;

// ---------------------------------------------------------------------------
// Estado da aplicação (store simples com render explícito)
// ---------------------------------------------------------------------------
const estado = {
  view: 'home',
  livros: [],
  livro: null,
  capitulo: 1,
  versiculos: [],
  origem: 'local',
  favoritos: new Set(),
  cores: new Map(),
  palavras: [],
  progresso: new Map(),
  prontos: new Set(),
  busca: '',
  resultadosBusca: null,
  testamento: 'TODOS',
  visualizacao: 'grade',
  fonte: 18,
  tema: 'noite',        // tema do APP: 'dia' (claro) | 'noite' (escuro)
  temaLeitura: 'noite', // tema da LEITURA: 'dia' | 'noite' | 'kindle'
  download: null,
  controleDownload: null,
  carregando: false,
};

const view = document.getElementById('view');
const leitorAtual = { ref: null };
// Portaria (soft gate) + painel do dono
let gateAtual = null; // tela “Acesso restrito”
let painelAtual = null; // painel do administrador
let estadoGate = null; // último status da portaria
let gateLiberado = false; // false até a portaria liberar este aparelho
let sinoTimer = null; // sino de pedidos do painel
let sinoUltimoPendentes = 0;
const sheet = criarBottomSheet({
  // A gaveta NUNCA pede a volta ao histórico por conta própria: ela usa este
  // caminho seguro, que RECUSA a volta quando a trilha do app já acabou — é
  // isso que fechava o app no Android (itens 73/75/76 do README).
  voltarNoHistorico,
  onAbrirVersiculo: (v) => irParaVersiculo(v),
  corDoVersiculo: (id) => estado.cores.get(Number(id)) || null,
  onMarcarCor: (dados) => marcarCorNoVersiculo(dados),
  onFavoritoMudou: ({ versiculoId, favorito, cor }) => {
    const id = Number(versiculoId);
    if (favorito) {
      estado.favoritos.add(id);
      if (cor) estado.cores.set(id, cor);
    } else {
      estado.favoritos.delete(id);
      estado.cores.delete(id);
    }
    pintarMarcaNoVersiculo(id, favorito ? cor || 'amarelo' : null);
  },
  // Palavra salva/removida: mantém a Home em dia sem esperar a próxima leitura do banco.
  onPalavraSalva: ({ salva, registro }) => {
    if (!registro) return;
    if (!salva) {
      estado.palavras = estado.palavras.filter((p) => p.chave !== registro.chave);
    } else {
      estado.palavras = [registro, ...estado.palavras.filter((p) => p.chave !== registro.chave)];
    }
  },
});

// ---------------------------------------------------------------------------
// Preferências (LocalStorage) — tema do app (dia/noite), tema da LEITURA
// (dia/noite/kindle) e tamanho da fonte. São independentes: dá para ficar no
// modo dia no app/painel e no modo kindle na leitura, cada um guardando o seu.
// ---------------------------------------------------------------------------
const TEMAS_APP = ['dia', 'noite'];
const TEMAS_LEITURA = ['dia', 'noite', 'kindle'];
const escolherTema = (valor, lista, padrao) => (lista.includes(valor) ? valor : padrao);

function carregarPreferencias() {
  const prefs = getPrefs();
  estado.fonte = Number(prefs.fonte || 18);
  estado.tema = escolherTema(prefs.tema, TEMAS_APP, 'noite');
  // Compatibilidade: quem já usava o antigo “Modo Kindle” continua no Kindle.
  const leituraSalva = prefs.temaLeitura || (prefs.kindle ? 'kindle' : 'noite');
  estado.temaLeitura = escolherTema(leituraSalva, TEMAS_LEITURA, 'noite');
  estado.testamento = prefs.testamento || 'TODOS';
  estado.visualizacao = prefs.visualizacao === 'lista' ? 'lista' : 'grade';
  aplicarFonte(estado.fonte, { salvar: false });
  aplicarTema(estado.tema, { salvar: false });
  aplicarTemaLeitura(estado.temaLeitura, { salvar: false });
}

function aplicarFonte(valor, { salvar = true } = {}) {
  const fonte = Math.max(FONTE_MIN, Math.min(FONTE_MAX, Number(valor) || 18));
  estado.fonte = fonte;
  document.documentElement.style.setProperty('--reading-font-size', `${fonte}px`);
  document.documentElement.style.setProperty('--font-size-versiculo', `${fonte}px`);
  const leitura = document.getElementById('font-readout');
  if (leitura) leitura.textContent = String(fonte);
  if (salvar) setPref('fonte', fonte);
}

/**
 * Troca só o ícone de uma ação do Painel Edge.
 * Antes as funções faziam `botao.innerHTML = ...`, o que apagaria o rótulo e a
 * descrição da linha; agora o SVG vive no seu próprio quadrado.
 */
function definirIconeDaAcao(botao, html) {
  if (!botao) return;
  const alvo = botao.querySelector('.edge-action__icon');
  if (alvo) alvo.innerHTML = html;
  else botao.innerHTML = html; // compatibilidade com botões antigos
}

/** Atualiza rótulo/descrição da ação sem tocar no ícone. */
function definirTextoDaAcao(botao, { rotulo, meta } = {}) {
  if (!botao) return;
  if (rotulo) {
    const alvo = botao.querySelector('.edge-action__label');
    if (alvo) alvo.textContent = rotulo;
  }
  if (meta !== undefined) {
    const alvo = botao.querySelector('.edge-action__meta');
    if (alvo) alvo.textContent = meta || '';
  }
}

/** Tema do APP: só “dia” (claro) e “noite” (escuro) — vale no app e no painel. */
function aplicarTema(valor, { salvar = true } = {}) {
  estado.tema = escolherTema(valor, TEMAS_APP, 'noite');
  document.documentElement.dataset.tema = estado.tema;
  const botao = document.getElementById('btn-tema');
  if (botao) {
    const vaiParaDia = estado.tema === 'noite';
    definirIconeDaAcao(botao, vaiParaDia ? ICONE_SOL : ICONE_LUA);
    const rotulo = vaiParaDia ? 'Mudar para o modo dia' : 'Mudar para o modo noite';
    botao.setAttribute('aria-label', rotulo);
    botao.title = rotulo;
    botao.setAttribute('aria-pressed', String(estado.tema === 'dia'));
    definirTextoDaAcao(botao, {
      rotulo: 'Aparência',
      meta: estado.tema === 'dia' ? 'Modo claro ativo' : 'Modo escuro ativo',
    });
  }
  if (salvar) setPref('tema', estado.tema);
}

/** Tema da LEITURA (dia · noite · kindle): fica salvo e só pinta a leitura. */
function aplicarTemaLeitura(valor, { salvar = true } = {}) {
  estado.temaLeitura = escolherTema(valor, TEMAS_LEITURA, 'noite');
  aplicarTemaDeLeituraNaTela();
  atualizarBotaoTemaLeitura();
  if (salvar) setPref('temaLeitura', estado.temaLeitura);
}

/** Nome bonito de cada tema + ordem do toque no botão da leitura. */
const NOME_DO_TEMA = { dia: 'Dia (claro)', noite: 'Noite (escuro)', kindle: 'Kindle (papel sépia)' };
const ORDEM_TEMAS = ['dia', 'noite', 'kindle'];

/** O botão da barra (só dentro do livro) mostra o tema atual da leitura. */
function atualizarBotaoTemaLeitura() {
  const botao = document.getElementById('btn-tema-leitura');
  if (!botao) return;
  const icones = { dia: ICONE_SOL, noite: ICONE_LUA, kindle: ICONE_LIVRO };
  definirIconeDaAcao(botao, icones[estado.temaLeitura] || ICONE_LIVRO);
  const rotulo = `Tema da leitura: ${NOME_DO_TEMA[estado.temaLeitura] || 'Kindle'} (toque para escolher)`;
  botao.setAttribute('aria-label', rotulo);
  botao.title = rotulo;
  definirTextoDaAcao(botao, {
    rotulo: 'Tema de leitura',
    meta: NOME_DO_TEMA[estado.temaLeitura] || 'Kindle',
  });
}

/**
 * Dono ÚNICO das ações do Painel Edge — assim ninguém briga por `.hidden`:
 *   • dentro do livro: favoritos + tema da LEITURA (sem baixar/verificar: ali
 *     o fluxo é ler, favoritar e ajustar o texto);
 *   • fora do livro: baixar/verificar + tema do app (dia/noite).
 */
function atualizarBotoesDaBarra() {
  const lendo = ['leitor', 'continuar'].includes(rotaAtual().nome);
  const btnBaixar = document.getElementById('btn-baixar');
  const btnTemaApp = document.getElementById('btn-tema');
  const btnTemaLivro = document.getElementById('btn-tema-leitura');
  const btnCapitulos = document.getElementById('btn-capitulos');
  const btnCodigo = document.getElementById('btn-codigo');
  if (btnBaixar) btnBaixar.hidden = !gateLiberado || lendo;
  if (btnTemaApp) btnTemaApp.hidden = lendo;
  if (btnTemaLivro) btnTemaLivro.hidden = !lendo;
  if (btnCapitulos) btnCapitulos.hidden = !lendo;
  if (btnCodigo) {
    btnCodigo.hidden =
      !gateLiberado || lendo || ['painel', 'ajustes'].includes(rotaAtual().nome);
  }
  atualizarBotaoTemaLeitura();
  painelEdge?.atualizarContagem?.();
}

// ---------------------------------------------------------------------------
// Menu dos 3 temas de leitura — abre pelo botão da barra, DENTRO do livro
// ---------------------------------------------------------------------------
let menuTemaLeitura = null;

function fecharMenuTemaLeitura() {
  menuTemaLeitura?.remove?.();
  menuTemaLeitura = null;
}

/**
 * Abre/fecha o menu dos temas. Tem FUNDO próprio (tocar fora fecha) — assim não
 * depende de listener no document, que era frágil. A âncora é opcional: se o
 * botão de leitura não estiver visível, o botão do app serve de âncora.
 */
function alternarMenuTemaLeitura(ancora) {
  if (menuTemaLeitura) {
    fecharMenuTemaLeitura();
    return;
  }
  const botao = ancora
    || document.getElementById('btn-tema-leitura')
    || document.getElementById('btn-tema');
  if (!botao) return;
  const icones = { dia: ICONE_SOL, noite: ICONE_LUA, kindle: ICONE_LIVRO };

  const cartao = el('div', { class: 'menu-tema', role: 'menu', 'aria-label': 'Tema da leitura' },
    ...ORDEM_TEMAS.map((id) =>
      el('button', {
        class: 'menu-tema__item',
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': String(estado.temaLeitura === id),
        dataset: { ativo: String(estado.temaLeitura === id) },
        onclick: () => {
          aplicarTemaLeitura(id);
          toast(`Tema da leitura: ${NOME_DO_TEMA[id]}`, 'info', 1400);
          fecharMenuTemaLeitura();
        },
      },
        el('span', { class: 'menu-tema__icone', html: icones[id] }),
        el('span', { class: 'menu-tema__nome' }, NOME_DO_TEMA[id]),
        estado.temaLeitura === id ? el('span', { class: 'menu-tema__ok' }, '✓') : null,
      )),
  );

  const fundo = el('div', {
    class: 'menu-tema__fundo',
    tabindex: '-1',
    onclick: (evento) => {
      if (evento.target === fundo) fecharMenuTemaLeitura(); // toque fora do cartão
    },
  }, cartao);

  document.body.append(fundo);
  menuTemaLeitura = fundo;

  const caixa = botao.getBoundingClientRect();
  // A alça do Painel Edge fica no canto inferior direito: se não houver espaço
  // abaixo dela, o menu abre PARA CIMA. Também escolhe o lado horizontal com
  // espaço, mantendo uma folga de 8px.
  const alturaMenu = cartao.offsetHeight || 0;
  const abaixo = caixa.bottom + 8;
  const acima = caixa.top - alturaMenu - 8;
  const topo = abaixo + alturaMenu <= window.innerHeight - 8
    ? abaixo
    : Math.max(8, acima);
  cartao.style.top = `${Math.round(topo)}px`;
  if (caixa.left < window.innerWidth / 2) {
    cartao.style.left = `${Math.max(8, Math.round(caixa.left))}px`;
    cartao.style.right = '';
  } else {
    cartao.style.left = '';
    cartao.style.right = `${Math.max(8, Math.round(window.innerWidth - caixa.right))}px`;
  }

  fundo.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape') fecharMenuTemaLeitura();
  });
  fundo.focus?.();
}

/** Fora da leitura o tema de leitura não encosta no app (nem no painel). */
function aplicarTemaDeLeituraNaTela() {
  const raiz = document.documentElement;
  const lendo = ['leitor', 'continuar'].includes(rotaAtual().nome);
  if (lendo) raiz.dataset.leitura = estado.temaLeitura;
  else delete raiz.dataset.leitura;
}

// ---------------------------------------------------------------------------
// Sumário do livro — botão do cabeçalho (DENTRO do livro) abre TODOS os
// capítulos em lista, com o título principal de cada um (1ª perícope da ARC).
// Quando o capítulo tem mais títulos, a setinha expande os demais — e o toque
// em cada título pula direto para o versículo onde ele começa.
// ---------------------------------------------------------------------------
let sumarioAberto = null;
let sumarioEntradaNoHistorico = false; // o painel empilhou uma entrada própria?
let sumarioPedindoFechamento = false; // ✕/Esc já pediu a volta (ignora repetidos)
let sumarioFocoAnterior = null;

/**
 * Fecha o painel do sumário.
 *
 * Por quê passa pelo histórico: o painel empilha uma entrada ao abrir. Sem
 * consumi-la, o “voltar” seguinte andaria no histórico com o painel já fechado
 * (o toque parecia “não fazer nada” e podia cair na Home).
 *
 * @param {{ viaHistorico?: boolean, semVoltarNoHistorico?: boolean }} opcoes
 *   viaHistorico=true         → quem fechou foi o popstate (a entrada já foi usada).
 *   semVoltarNoHistorico=true → outra navegação vai SUBSTITUIR a entrada do painel.
 * @returns {boolean} true quando tratou o fechamento.
 */
function fecharSumario({ viaHistorico = false, semVoltarNoHistorico = false } = {}) {
  if (!sumarioAberto) return false;
  if (viaHistorico || semVoltarNoHistorico || !sumarioEntradaNoHistorico) {
    fecharSumarioDeFato();
    return true;
  }
  if (sumarioPedindoFechamento) return true; // já pediu: ignora o toque repetido
  sumarioPedindoFechamento = true;
  // Caminho seguro: com a trilha no fim, fecha direto; com entrada acima da
  // base, pede a volta e o popstate conclui (o app nunca é fechado aqui).
  voltarNoHistorico({
    aoAcabar: () => {
      sumarioPedindoFechamento = false;
      fecharSumarioDeFato();
    },
  });
  return true;
}

/** Remove o painel de fato (parte comum de TODO fechamento). */
function fecharSumarioDeFato() {
  const painel = sumarioAberto;
  sumarioAberto = null;
  sumarioEntradaNoHistorico = false;
  sumarioPedindoFechamento = false;
  painel?.remove?.();
  if (sumarioFocoAnterior?.isConnected) {
    try { sumarioFocoAnterior.focus({ preventScroll: true }); } catch { /* segue */ }
  }
  sumarioFocoAnterior = null;
}

/** Vai direto à perícope de um título (capítulo + versículo onde ele começa). */
async function irParaPericope(capitulo, numero) {
  await irParaCapituloNumero(capitulo); // já no capítulo: não recarrega nada
  destacarVersiculoPorNumero(numero);
}

/** Como `destacarVersiculo`, mas pelo NÚMERO do versículo — o id muda conforme
 *  a origem do texto (Supabase × bundle estático), o número não. O rAF espera
 *  a restauração de posição do capítulo (também em rAF) para a rolagem vencer. */
function destacarVersiculoPorNumero(numero) {
  requestAnimationFrame(() => {
    const alvo = view.querySelector(`.versiculo[data-numero="${numero}"]`);
    if (!alvo) return;
    alvo.scrollIntoView({ behavior: 'smooth', block: 'center' });
    alvo.classList.add('versiculo--ativo');
    setTimeout(() => alvo.classList.remove('versiculo--ativo'), 2200);
  });
}

/** Abre o painel do sumário (tela cheia, sobre a leitura). */
async function abrirSumario() {
  const livro = estado.livro;
  if (!livro || sumarioAberto) return;

  // Capítulos já marcados como lidos (marcação manual, reversível) — o painel
  // mostra o ✓ ao lado de cada um, a partir da mesma fonte da barra da Home.
  const lidos = new Set(
    (estado.progresso.get(Number(livro.id))?.capitulos_concluidos || []).map(Number),
  );

  sumarioFocoAnterior = document.activeElement;
  const lista = el('ol', { class: 'sumario__lista' });
  const painel = el('div', {
    class: 'sumario',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `Sumário de ${livro.nome}`,
    tabindex: '-1',
  },
    el('header', { class: 'sumario__topo' },
      el('h2', { class: 'sumario__titulo' }, `${livro.nome} — capítulos`),
      el('button', {
        class: 'icon-btn',
        type: 'button',
        'aria-label': 'Fechar sumário',
        title: 'Fechar',
        html: ICONE_FECHAR,
        onclick: () => fecharSumario(),
      }),
    ),
    lista,
  );

  painel.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape') fecharSumario();
    // As setas não podem trocar de capítulo por baixo do painel.
    if (evento.key === 'ArrowLeft' || evento.key === 'ArrowRight') evento.stopPropagation();
  });

  document.body.append(painel);
  sumarioAberto = painel;
  painel.focus?.();

  // Entrada própria no histórico: o “voltar” do sistema fecha SÓ o sumário e
  // mantém a pessoa na leitura (antes, o popstate caía na tela inicial).
  try {
    history.pushState({ biblia: 'sumario' }, '', location.hash || '#/');
    sumarioEntradaNoHistorico = true;
  } catch {
    sumarioEntradaNoHistorico = false;
  }

  lista.append(el('li', { class: 'sumario__vazio' }, 'Carregando capítulos…'));
  let capitulos = [];
  try {
    capitulos = await listarTitulosDosCapitulos(livro);
  } catch (erro) {
    console.warn('[app] falha ao carregar os títulos do sumário:', erro);
  }
  if (sumarioAberto !== painel) return; // fecharam enquanto carregava

  limpar(lista);
  if (!capitulos.length) {
    lista.append(el('li', { class: 'sumario__vazio' }, 'Não foi possível montar o sumário agora.'));
    return;
  }

  let algumTitulo = false;
  capitulos.forEach(({ capitulo, titulos }) => {
    const [principal, ...extras] = titulos;
    if (titulos.length) algumTitulo = true;
    const capituloLido = lidos.has(Number(capitulo));

    const botaoCapitulo = el('button', {
      class: 'sumario__capitulo',
      type: 'button',
      'aria-label': `Capítulo ${capitulo}${capituloLido ? ' — lido' : ''}${principal ? `: ${principal.texto}` : ''}`,
      title: principal
        ? `Ir para ${livro.nome} ${capitulo} — ${principal.texto}`
        : `Ir para ${livro.nome} ${capitulo}`,
      onclick: () => {
        if (sumarioPedindoFechamento) return; // ✕/voltar a caminho: não navega por baixo
        // Mesmo capítulo: só fecha (pelo caminho seguro do histórico).
        // Outro capítulo: a rota nova SUBSTITUI a entrada do sumário (o
        // “voltar” cai no capítulo de onde o painel foi aberto).
        const mesmoCapitulo = Number(capitulo) === Number(estado.capitulo);
        fecharSumario({ semVoltarNoHistorico: !mesmoCapitulo });
        if (!mesmoCapitulo) irParaCapituloNumero(capitulo);
      },
    },
      el('span', { class: 'sumario__numero' }, String(capitulo)),
      principal ? el('span', { class: 'sumario__texto' }, principal.texto) : null,
      capituloLido
        ? el('span', {
            class: 'sumario__lido',
            'aria-hidden': 'true',
            title: 'Capítulo lido',
          }, '✓')
        : null,
    );

    const linha = el('div', {
      class: 'sumario__linha',
      dataset: { atual: String(Number(capitulo) === Number(estado.capitulo)) },
    }, botaoCapitulo);

    let blocoExtras = null;
    if (extras.length) {
      const seta = el('button', {
        class: 'sumario__seta',
        type: 'button',
        'aria-expanded': 'false',
        'aria-label': `Mostrar os outros ${extras.length} títulos do capítulo ${capitulo}`,
        title: `Mostrar os outros ${extras.length} títulos do capítulo ${capitulo}`,
        html: ICONE_SETA,
      });
      seta.addEventListener('click', () => {
        const abrindo = blocoExtras.hidden;
        blocoExtras.hidden = !abrindo;
        seta.setAttribute('aria-expanded', String(abrindo));
      });
      linha.append(seta);

      blocoExtras = el('ul', { class: 'sumario__extras', hidden: true },
        ...extras.map((titulo) => el('li', {},
          el('button', {
            class: 'sumario__extra',
            type: 'button',
            title: `Ir para ${livro.nome} ${capitulo}:${titulo.numero}`,
            onclick: () => {
              if (sumarioPedindoFechamento) return; // ✕/voltar a caminho: não navega por baixo
              const mesmoCapitulo = Number(capitulo) === Number(estado.capitulo);
              fecharSumario({ semVoltarNoHistorico: !mesmoCapitulo });
              irParaPericope(capitulo, titulo.numero).catch(() => null);
            },
          }, titulo.texto),
        )),
      );
    }

    lista.append(el('li', { class: 'sumario__item' }, linha, blocoExtras));
  });

  if (!algumTitulo) {
    lista.prepend(el('li', { class: 'sumario__vazio' },
      'Títulos deste livro ainda não estão no aparelho — eles aparecem com conexão '
      + 'ou depois de baixar o livro.'));
  }

  lista.querySelector('[data-atual="true"]')?.scrollIntoView({ block: 'center' });
}

// ---------------------------------------------------------------------------
// Progresso do download (o chip de conexão saiu da barra: o botão mostra o %)
// ---------------------------------------------------------------------------
function mostrarProgressoNoBotao(porcentagem) {
  const botao = document.getElementById('btn-baixar');
  if (!botao) return;
  if (porcentagem == null) {
    delete botao.dataset.progresso;
    return;
  }
  const valor = `${Math.round(porcentagem)}%`;
  botao.dataset.progresso = valor;
  definirTextoDaAcao(botao, { meta: `Baixando… ${valor}` });
}

// ---------------------------------------------------------------------------
// Barra do app: UM botão só que instala, baixa ou verifica — conforme o estado
//   • app ainda não instalado → oferece a instalação (iOS: instruções manuais);
//   • conteúdo offline incompleto → baixa o que falta (progresso no chip);
//   • tudo baixado → faz a verificação geral e mostra o resumo.
// ---------------------------------------------------------------------------
const ICONE_BAIXAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z"/></svg>';
const ICONE_VERIFICAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>';
// Ícones do botão de tema do app (sol = ir para o dia · lua = ir para a noite).
const ICONE_SOL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.76 4.84l-1.8-1.79-1.41 1.41 1.79 1.79 1.42-1.41zM4 10.5H1v2h3v-2zm9-9.95h-2V3.5h2V.55zm7.45 3.91l-1.41-1.41-1.79 1.79 1.41 1.41 1.79-1.79zm-3.21 13.7l1.79 1.8 1.41-1.41-1.8-1.79-1.4 1.4zM20 10.5v2h3v-2h-3zm-8-5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm-1 16.95h2V19.5h-2v2.95zm-7.45-3.91l1.41 1.41 1.79-1.8-1.41-1.41-1.79 1.8z"/></svg>';
const ICONE_LUA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z"/></svg>';
const ICONE_LIVRO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zM6 4h5v8l-2.5-1.5L6 12V4z"/></svg>';
const ICONE_SETA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z"/></svg>';
const ICONE_FECHAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
const ROTULO_BAIXAR = {
  instalar: 'Instalar o aplicativo neste aparelho',
  baixar: 'Baixar o conteúdo que falta para ler offline',
  verificar: 'Verificar o conteúdo offline deste aparelho',
};

/** Modo atual do botão: 'instalar' | 'baixar' | 'verificar'. */
function modoDoBotaoBaixar() {
  if (!estaInstalado() && (podeInstalar() || ehIOS())) return 'instalar';
  return (estado.prontos?.size || 0) >= 66 ? 'verificar' : 'baixar';
}

function atualizarBotaoBaixar() {
  const botao = document.getElementById('btn-baixar');
  if (!botao) return;
  const modo = modoDoBotaoBaixar();
  botao.dataset.modo = modo;
  definirIconeDaAcao(botao, modo === 'verificar' ? ICONE_VERIFICAR : ICONE_BAIXAR);
  botao.setAttribute('aria-label', ROTULO_BAIXAR[modo]);
  botao.title = ROTULO_BAIXAR[modo];
  const textos = {
    instalar: { rotulo: 'Instalar app', meta: 'Adicionar à tela inicial' },
    baixar: { rotulo: 'Offline', meta: 'Baixar o conteúdo que falta' },
    verificar: { rotulo: 'Offline', meta: 'Verificar conteúdo neste aparelho' },
  };
  definirTextoDaAcao(botao, textos[modo] || textos.baixar);
}

async function tocarBaixar() {
  const botao = document.getElementById('btn-baixar');
  const modo = modoDoBotaoBaixar();

  // 1) Ainda não é app instalado: oferece a instalação.
  if (modo === 'instalar') {
    if (podeInstalar()) {
      const resultado = await instalar();
      if (resultado === 'instalado') toast('Aplicativo instalado neste aparelho ✅', 'ok', 4200);
      else if (resultado === 'recusado') toast('Instalação cancelada', 'info', 2600);
      else toast('Instalação indisponível neste navegador', 'info', 3600);
    } else {
      toast('Instalação indisponível neste navegador', 'info', 3600);
    }
    atualizarBotaoBaixar();
    return;
  }

  // 2) Já está baixando? O toque no mesmo botão cancela.
  if (estado.controleDownload) {
    estado.controleDownload.cancelar();
    estado.controleDownload = null;
    mostrarProgressoNoBotao(null);
    atualizarBotaoBaixar();
    toast('Download cancelado — dá para retomar depois', 'info', 3200);
    return;
  }

  if (!botao) return;
  botao.disabled = true;
  try {
    const resumo = await verificarDownload().catch(() => null);
    const livros = resumo?.livros ?? estado.prontos.size;

    // 3) Conteúdo completo → verificação geral com resumo.
    if (livros >= 66) {
      toast(
        `Verificação: ${livros}/66 livros · ${numeroBr(resumo?.versiculos || 0)} versículos neste aparelho ✅`,
        'ok',
        5600,
      );
      return;
    }

    // 4) Faltando conteúdo → baixa (o progresso aparece na ação Offline do painel).
    toast('Baixando o conteúdo para leitura offline…', 'info', 3200);
    const controle = iniciarDownload({
      onProgresso: (novo) => {
        estado.download = novo;
        mostrarProgressoNoBotao((novo?.progresso || 0) * 100);
      },
    });
    estado.controleDownload = controle;
    const final = await controle.promessa;
    estado.download = final;
    await carregarLivrosProntos();
    const desc = descreverEstado(final);
    toast(`${desc.titulo} · ${desc.detalhe}`, final.status === 'erro' ? 'erro' : 'ok', 4600);
  } finally {
    estado.controleDownload = null;
    botao.disabled = false;
    mostrarProgressoNoBotao(null);
    atualizarBotaoBaixar();
  }
}

// ---------------------------------------------------------------------------
// Dados derivados (progresso por livro + livros já baixados)
// ---------------------------------------------------------------------------
async function carregarProgresso() {
  const regs = await listarProgresso();
  // Modelos antigos (“posição mais distante” / “capítulos abertos”): preserva
  // a contagem e a porcentagem que já existem; só a lista de capítulos pode
  // faltar. Nunca transformar um progresso antigo em zero — isso apagava os
  // 20 capítulos de Gênesis de quem já tinha lido. O sync usa `legado` para
  // não empurrar uma lista incompleta por cima da lista de outro aparelho.
  for (const reg of regs) {
    const lista = Array.isArray(reg.capitulos_concluidos) ? reg.capitulos_concluidos : [];
    const quantidade = Math.max(Number(reg.capitulos_lidos) || 0, lista.length);
    const incompleto = !Array.isArray(reg.capitulos_concluidos) || lista.length < quantidade;
    if (!incompleto) continue;
    reg.capitulos_concluidos = lista;
    reg.capitulos_lidos = quantidade;
    if (!Number(reg.porcentagem) && quantidade > 0 && Number(reg.totalCapitulos) > 0) {
      reg.porcentagem = Math.round((quantidade / Number(reg.totalCapitulos)) * 10000) / 100;
    }
    // Marca o modelo antigo. O sync NÃO pode empurrar esta lista incompleta
    // por cima da lista nova que outro aparelho já sincronizou.
    reg.legado = true;
    delete reg.capitulo_max;
    delete reg.capitulos_visitados;
    // eslint-disable-next-line no-await-in-loop
    await salvarProgresso(reg, {
      atualizadoEm: reg.atualizado_em,
      pendente: reg.pendente !== false,
    }).catch(() => null);
  }
  estado.progresso = new Map(regs.map((r) => [Number(r.livro_id), r]));
  return estado.progresso;
}

async function carregarLivrosProntos() {
  const prontos = new Set();
  for (const livro of estado.livros) {
    // eslint-disable-next-line no-await-in-loop
    const marcado = await getMeta(`livro_pronto_${livro.id}`, false);
    if (marcado) prontos.add(Number(livro.id));
  }
  estado.prontos = prontos;
  return prontos;
}

async function carregarFavoritosEmMemoria() {
  const favs = await listarFavoritos();
  estado.favoritos = new Set(favs.map((f) => Number(f.versiculo_id)));
  // Cor de marcação por versículo (favorito com cor — paleta do schema).
  estado.cores = new Map(favs.map((f) => [Number(f.versiculo_id), f.cor || 'amarelo']));
  return estado.favoritos;
}

/** Palavras (linha do tempo) em memória — usadas por Minhas Palavras e pelo painel. */
async function carregarPalavrasEmMemoria() {
  estado.palavras = await listarPalavras();
  return estado.palavras;
}

/**
 * Puxa favoritos, Palavras e progresso do Supabase e atualiza a Home.
 *
 * Roda em segundo plano para não atrasar a abertura. É o que faz um aparelho
 * novo (ou uma aba anônima) se encher com os dados do código recém-entrado.
 */
async function sincronizarDadosRemotos({ redesenhar = true } = {}) {
  await Promise.allSettled([
    sincronizarFavoritos(),
    sincronizarPalavras(),
    sincronizarProgresso(),
  ]);
  await Promise.allSettled([
    carregarFavoritosEmMemoria(),
    carregarPalavrasEmMemoria(),
    carregarProgresso(),
  ]);

  if (!redesenhar) return;
  if (rotaAtual().nome !== 'home') return;
  // Não atropela quem está digitando na busca (o render recria o campo).
  const ativo = document.activeElement;
  const digitando = ativo && ['INPUT', 'TEXTAREA'].includes(ativo.tagName);
  if (!digitando && !sumarioAberto) renderHomeView();
}

/**
 * Renova o último acesso do PERFIL e, se ele ficou 3 meses sem acesso, cria
 * um código novo para este aparelho (o perfil antigo já foi limpo). Chamado
 * na abertura e quando o app volta ao primeiro plano.
 */
async function atualizarCodigoEmSegundoPlano({ forcar = false } = {}) {
  const resultado = await validarCodigoAcesso({ forcar }).catch(() => null);
  if (resultado?.ok) return resultado;

  if (resultado?.motivo === 'sem_codigo' || resultado?.motivo === 'invalido' || resultado?.motivo === 'expirado') {
    const novo = await garantirCodigoAcesso().catch(() => null);
    if (novo?.ok && resultado?.motivo !== 'sem_codigo') {
      toast('Este perfil ficou 3 meses sem acesso e foi limpo — um novo código foi criado para este aparelho.', 'info', 5600);
    } else if (novo?.motivo === 'codigo_existente') {
      toast('Este perfil já tem um código único. Use o código que você guardou; ele não muda.', 'info', 5600);
    }
    return novo;
  }
  return null;
}

/** Pinta (ou limpa) a marca de cor do versículo na tela, sem re-render. */
function pintarMarcaNoVersiculo(versiculoId, cor) {
  const alvo = view.querySelector(`.versiculo[data-id="${Number(versiculoId)}"]`);
  if (!alvo) return;
  if (cor) alvo.dataset.cor = cor;
  else delete alvo.dataset.cor;
  alvo.classList.toggle('versiculo--favorito', estado.favoritos.has(Number(versiculoId)));
}

/** Aplica (ou remove) a cor de marcação do versículo — usado pela gaveta. */
async function marcarCorNoVersiculo({ versiculo, referencia, cor }) {
  const id = Number(versiculo.id);
  if (cor) {
    await definirCorDoVersiculo(versiculo, referencia, cor);
    estado.favoritos.add(id);
    estado.cores.set(id, cor);
    pintarMarcaNoVersiculo(id, cor);
    toast(`Versículo marcado com ${cor}`, 'ok', 1400);
    return;
  }
  if (estado.favoritos.has(id)) {
    await alternarFavorito(versiculo, referencia);
    estado.favoritos.delete(id);
    estado.cores.delete(id);
    pintarMarcaNoVersiculo(id, null);
    toast('Marcação removida', 'info', 1400);
  }
}

// ---------------------------------------------------------------------------
// Rotas (hash): #/ · #/livro/<id>/<cap> · #/favoritos · #/ajustes · #/continuar
// ---------------------------------------------------------------------------
function rotaAtual() {
  const hash = (location.hash || '').replace(/^#/, '');
  const partes = hash.split('/').filter(Boolean);
  if (!partes.length) {
    // Rota limpa (sem “#”): /painel — o link curto do painel do dono.
    const limpa = (location.pathname || '').replace(/\/+$/, '').replace(/^\//, '');
    if (limpa === 'painel') return { nome: 'painel' };
    return { nome: 'home' };
  }
  if (partes[0] === 'livro') {
    return { nome: 'leitor', livroId: Number(partes[1]), capitulo: Number(partes[2] || 1) };
  }
  if (partes[0] === 'favoritos') return { nome: 'favoritos' };
  if (partes[0] === 'palavras') return { nome: 'palavras' };
  if (partes[0] === 'painel') return { nome: 'painel' };
  if (partes[0] === 'ajustes') return { nome: 'ajustes' };
  if (partes[0] === 'download') return { nome: 'ajustes', secao: 'download' };
  if (partes[0] === 'continuar') return { nome: 'continuar' };
  return { nome: 'home' };
}

// ---------------------------------------------------------------------------
// Navegação com histórico REAL (src/utils/historico.js) — corrige o “voltar
// sem retorno”. Cada TELA empilha UMA entrada; dentro do leitor, trocar de
// capítulo SUBSTITUI a entrada (o “voltar” cai direto na tela anterior — a
// Home tem o “Continuar leitura” para retomar de onde parou), inclusive com
// o botão físico do Android.
// ---------------------------------------------------------------------------
const nav = criarNavegacao({
  janela: window,
  aoRenderizar: () => render(),
  aoVoltarSemTrilha: () => toast('Você já está na tela inicial', 'info', 1600),
});

// A gaveta inferior participa do “voltar” — e a regra é UMA por gesto:
//   • ✕ da gaveta, “‹”, botão do Android e arrastar para baixo → passo a passo
//       (sub-tela → opções → fecha → tela anterior)
//   • toque no fundo e Esc                                      → fechar de uma vez
// Toda a decisão mora em `src/utils/gavetaEstado.js` (com testes na §12 do
// `npm run test:navegacao`); aqui só ligamos a navegação à gaveta.
nav.registrarCamada({
  // Ordem das camadas sobre a tela: Painel Edge → sumário → gaveta. Os três
  // nunca precisam estar abertos ao mesmo tempo, mas o “voltar” sempre fecha
  // SÓ a camada do topo.
  fechar: () => {
    if (painelEdge?.estaAberto?.()) return painelEdge.fechar();
    if (sumarioAberto) return fecharSumario();
    return Boolean(sheet.voltarUmPasso?.());
  },
  fecharViaHistorico: () => {
    if (painelEdge?.estaAberto?.()) return painelEdge.fecharPeloSistema();
    if (sumarioAberto) return fecharSumario({ viaHistorico: true });
    return sheet.fecharPeloSistema?.() === true;
  },
});

const navegar = (hash, opcoes) => nav.ir(hash, opcoes);
const empilhar = (hash) => nav.empilhar(hash);
const substituir = (hash) => nav.substituir(hash);
const voltarNoApp = () => nav.voltar();

/**
 * Fecha o Painel Edge (se aberto) e só depois executa a ação escolhida.
 * O fechamento passa pelo histórico, como a gaveta e o sumário: o “voltar” do
 * Android nunca encontra uma camada invisível para consumir.
 */
function executarComPainelFechado(acao) {
  if (typeof acao !== 'function') return;
  if (painelEdge?.estaAberto?.()) {
    painelEdge.fechar({ depois: acao });
    return;
  }
  acao();
}

/** O “Voltar” do Painel Edge fecha o painel e, no passo seguinte, a rota. */
function voltarRotaComPainel() {
  if (painelEdge?.estaAberto?.()) {
    painelEdge.fechar({ depois: voltarNoApp });
    return;
  }
  voltarNoApp();
}

// ---------------------------------------------------------------------------
// Sair do app: “aperte novamente para sair” — SÓ nas telas sem para onde voltar
//
// Regra (definida pelo dono): o “voltar” do aparelho só pode FECHAR o app
// quando a tela visível não tem para onde voltar dentro do app —
//     • Home (a lista de livros)  • Painel (tela inicial, independente)
//     • tela de autorização (“acesso restrito”)
// Em qualquer outra tela (leitura, favoritos, ajustes…), o “voltar” é SEMPRE
// navegação interna: nunca conta para sair — nem com a gaveta aberta, nem
// apertando rápido várias vezes.
//
// A decisão (e o estado) mora em `src/utils/guardaSaida.js`, com testes; aqui
// só ligamos o histórico e o aviso.
// ---------------------------------------------------------------------------
const guardaSaida = criarGuardaDeSaida();

/**
 * Pede UMA volta ao histórico — mas **nunca** quando a trilha do app já acabou.
 *
 * POR QUE ISTO EXISTE (leia antes de trocar por `history.back()` cru):
 * no Android (PWA instalado/WebAPK), um `history.back()` com a WebView **no fim
 * da trilha** é o que FECHA o app. Era por aí que ele se fechava “sozinho”
 * dentro do livro (itens 73 e 75 do README): alguma camada pedia a volta, a
 * trilha já estava no fim, e quem fechava era o sistema.
 *
 * Regra: se existe entrada acima da base do app, pede a volta (navegação
 * interna de verdade). Se NÃO existe, avisa quem chamou (`aoAcabar`) — quem
 * chama decide outro destino (voltar às opções, ir para a Home), jamais sair.
 *
 * @param {{ aoAcabar?: Function }} opcoes
 * @returns {boolean} true quando a volta foi realmente pedida ao histórico
 */
function voltarNoHistorico({ aoAcabar } = {}) {
  if (nav.estaNaRaiz?.()) {
    if (typeof aoAcabar === 'function') aoAcabar();
    return false;
  }
  history.back();
  return true;
}

/**
 * A tela DESENHADA é a fonte da verdade da guarda de saída — e ela muda também
 * por caminhos que NÃO passam pelo `render()` da rota (o leitor abre com
 * `empilhar` + `renderLeitor`, a gaveta fecha sem repintar a rota, os Ajustes
 * se redesenham sozinhos…). Por isso TODO desenho de tela passa por aqui.
 *
 * Sem isto a guarda continuava “achando” que a Home estava na tela com o livro
 * aberto: o “Aperte novamente para sair” aparecia DENTRO do livro e o toque
 * seguinte fechava o app (bug relatado — item 75 do README).
 */
function marcarTelaDesenhada(nome) {
  const rota = String(nome || 'home');
  // Rota no <main>: o CSS de telas grandes usa [data-rota] para escolher a
  // largura (leitura = coluna confortável; Home/listas = colunas largas).
  view.dataset.rota = rota;
  document.documentElement.dataset.rota = rota; // diagnóstico (?debug=1)
  guardaSaida.definirTela(rota);
  armarGuardaDeSaida();
}

/**
 * Tira a marca de guarda de uma entrada que ficou no topo com uma tela de
 * DENTRO do app na frente.
 *
 * POR QUE ISTO EXISTE: uma entrada-guarda “esquecida” no topo é justamente o
 * que fazia o “Aperte novamente para sair” disparar **dentro do livro** (era o
 * relato: o 1º “voltar” avisava e o 2º fechava tudo). Aqui a marca `saida` é
 * substituída por uma entrada comum do app — assim aquele toque deixa de ter
 * como contar como saída, em qualquer caminho (desenho da tela ou `popstate`).
 */
function tirarGuardaDoTopo() {
  if (guardaSaida.naRaiz()) return false; // nas raízes a guarda é bem-vinda
  if (!history.state?.saida) return false;
  try {
    history.replaceState({ app: true, rota: location.hash || '#/' }, '');
    return true;
  } catch {
    return false; // sem replaceState: segue como está
  }
}

/**
 * Põe (ou dispensa) a entrada-guarda no histórico conforme a tela DESENHADA.
 * Fora das telas-raiz a guarda é desarmada — uma guarda que ficou para trás no
 * histórico não pode disparar o “sair” com o app no meio da leitura.
 */
function armarGuardaDeSaida() {
  if (guardaSaida.sincronizar().acao === 'armar') {
    try {
      history.pushState({ app: true, saida: true }, '');
    } catch {
      /* sem pushState: o “voltar” sai direto, como antes */
    }
    return;
  }
  tirarGuardaDoTopo();
  garantirPisoDaTrilha();
}

/**
 * AUTO-CURA DA TRILHA — com uma tela que TEM para onde voltar (leitura, gaveta,
 * painel numa sub-tela…), o app precisa de **ao menos uma entrada acima da
 * base** do histórico. Sem ela o 1º “voltar” já cai fora do app — e no Android
 * (PWA instalado) isso FECHA o app: é o mecanismo por trás dos itens 73/75/76.
 *
 * Acontece de verdade em dois casos: (1) link direto — o app abre no capítulo e
 * a base do histórico *é* o capítulo; (2) trilha desalinhada por qualquer
 * caminho (gesto do sistema, restauração, versão antiga em cache). Por isso,
 * além do desenho da tela, todo `popstate` passa por aqui: se a trilha ficou no
 * fim fora das telas-raiz, o piso é reposto na hora.
 *
 * @returns {boolean} true quando o piso foi reposto
 */
function garantirPisoDaTrilha() {
  if (guardaSaida.naRaiz()) return false; // telas-raiz: quem manda é a guarda
  if (!nav.estaNaRaiz()) return false; // já há entrada acima da base
  try {
    history.pushState({ app: true }, '');
    return true;
  } catch {
    return false; // sem pushState: segue como está
  }
}

/** Últimos “voltar” decididos (diagnóstico em Ajustes — 8 mais recentes). */
const ULTIMOS_VOLTARES = [];

function registrarVoltar(tela, acao) {
  const hora = new Date().toLocaleTimeString('pt-BR');
  ULTIMOS_VOLTARES.unshift(`${hora} · tela ${tela} · ${acao}`);
  if (ULTIMOS_VOLTARES.length > 8) ULTIMOS_VOLTARES.length = 8;
}

window.addEventListener('popstate', (evento) => {
  // A tela que vale é a que estava DESENHADA antes deste “voltar” (o render da
  // rota nova acontece depois, no listener do nav).
  const telaAntes = guardaSaida.telaVisivel();

  // Painel Edge aberto: este popstate é o fechamento DELE, não uma tentativa
  // de sair. Sem esta guarda, fechar o painel com o botão físico na Home caía
  // na entrada de saída e mostrava “Aperte novamente para sair” (e re-armava
  // outra entrada). O nav.aoPop, listener seguinte, fecha a camada.
  if (painelEdge?.estaAberto?.()) {
    guardaSaida.limparAviso?.();
    registrarVoltar(telaAntes, 'painel');
    return;
  }

  const acao = guardaSaida.aoPop({ state: evento.state || {}, telaAntes });
  registrarVoltar(telaAntes, acao);

  if (acao === 'sair') {
    // Segundo toque na tela-raiz: deixa sair. NADA de re-armar aqui — uma
    // entrada nova fingiria histórico e o sistema nunca fecharia o app (a
    // WebView precisa chegar ao fim da trilha para a saída valer).
    history.back();
    return;
  }
  if (acao === 'avisar') {
    toast('Aperte novamente para sair', 'info', 1800);
    armarGuardaDeSaida();
    return;
  }
  if (acao === 'home') {
    // O “voltar” caiu na BASE do app com uma tela que TEM para onde voltar
    // (leitura, gaveta, abas…): em vez de arriscar sair, o app mostra a Home.
    // A entrada-base vira a própria Home — assim o próximo “voltar” encontra
    // uma raiz de verdade, com o “aperte novamente” valendo.
    navegar('#/', { replace: true });
    armarGuardaDeSaida();
    return;
  }
  // 'nada': navegação interna — quem repinta a rota é o listener do nav. Se a
  // entrada em que caímos for uma guarda antiga e a tela for de DENTRO do app,
  // ela deixa de ser guarda: o “Aperte novamente para sair” não tem como
  // disparar aqui dentro (item 78 — era o relato do dono).
  tirarGuardaDoTopo();
});

// ---------------------------------------------------------------------------
// Tela: Home
// ---------------------------------------------------------------------------
function renderHomeView() {
  marcarTelaDesenhada('home');
  definirTitulo({
    titulo: 'Bíblia ARC',
    subtitulo: 'Almeida Revista e Corrigida — 1948',
    voltar: false,
  });

  // A Home aparece na hora (o splash não segura mais a tela): enquanto os livros
  // não chegam do IndexedDB, mostra um recado curto e se completa sozinha.
  if (!estado.livros.length) {
    view.replaceChildren(el('p', { class: 'vazio' }, 'Carregando os livros…'));
    return;
  }

  leitorAtual.ref = renderHome(view, {
    livros: estado.livros,
    progressoPorLivro: estado.progresso,
    prontos: estado.prontos,
    busca: estado.busca,
    testamento: estado.testamento,
    resultadosBusca: estado.resultadosBusca,
    continuar: ultimaLeitura(),
    onAbrirLivro: (livro, capitulo) => abrirLivro(livro, capitulo),
    onAbrirVersiculo: (v) => irParaVersiculo(v),
    onBuscar: async (termo) => {
      estado.busca = termo;
      estado.resultadosBusca = termo.trim().length >= 3 ? await buscarNoTexto(termo) : null;
      renderHomeView();
    },
    onFiltrar: (valor) => {
      estado.testamento = valor;
      setPref('testamento', valor);
      renderHomeView();
    },
    visualizacao: estado.visualizacao,
    onMudarVisualizacao: (modo) => {
      estado.visualizacao = modo === 'lista' ? 'lista' : 'grade';
      setPref('visualizacao', estado.visualizacao);
      renderHomeView();
    },
  });
}

/**
 * Último capítulo lido (para o card "Continuar leitura").
 *
 * A posição salva por ESTE aparelho manda. O progresso sincronizado é só o
 * fallback para aparelho novo (ou antes da primeira posição ser gravada):
 * `atualizado_em` é compartilhado com o sync e já causou o cartão saltar para
 * um livro aleatório quando o pull remoto carimbava todos os registros.
 */
function ultimaLeitura() {
  const pos = getLastPosition();
  if (pos) {
    const livro = estado.livros.find((l) => Number(l.id) === Number(pos.livro_id));
    if (livro) {
      const progresso = estado.progresso.get(Number(pos.livro_id));
      return {
        livro,
        nome: livro.nome,
        capitulo: Math.max(1, Number(pos.capitulo) || 1),
        porcentagem: Number(progresso?.porcentagem) || 0,
      };
    }
  }

  const quando = (valor) => {
    if (typeof valor === 'number' && Number.isFinite(valor)) return valor;
    const ms = Date.parse(valor);
    return Number.isFinite(ms) ? ms : 0;
  };
  const registros = [...estado.progresso.values()].sort(
    (a, b) => quando(b.atualizado_em) - quando(a.atualizado_em),
  );
  const ultimo = registros[0];
  if (!ultimo) return null;
  const livro = estado.livros.find((l) => Number(l.id) === Number(ultimo.livro_id));
  if (!livro) return null;
  return { livro, nome: livro.nome, capitulo: ultimo.capitulo, porcentagem: ultimo.porcentagem };
}

// ---------------------------------------------------------------------------
// Tela: Leitor (Etapa 5)
// ---------------------------------------------------------------------------
/** Estamos na tela de leitura? (usado por tema, barra e posição de leitura). */
const estaLendo = () => ['leitor', 'continuar'].includes(rotaAtual().nome);

// ---------------------------------------------------------------------------
// Onde a leitura parou — livro + capítulo + versículo visível + rolagem — para
// voltar exatamente ali (inclusive depois de recarga/atualização do app).
// ---------------------------------------------------------------------------
let posicaoTimer = null;

/** Primeiro versículo visível na tela (a âncora da posição). */
function primeiroVersiculoVisivel() {
  const linhas = view.querySelectorAll('.versiculo');
  if (!linhas.length) return null;
  for (const linha of linhas) {
    if (linha.getBoundingClientRect().top >= 8) return linha;
  }
  return linhas[linhas.length - 1];
}

/** Guarda a posição atual (chamado ao rolar, ao sair do app e ao trocar tela). */
function guardarPosicaoDeLeitura() {
  const livro = estado.livro;
  if (!livro || !estaLendo()) return;
  const alvo = primeiroVersiculoVisivel();
  const pos = {
    livro_id: Number(livro.id),
    capitulo: Number(estado.capitulo),
    versiculo_id: alvo ? Number(alvo.dataset.id) || null : null,
    scrollY: Math.round(window.scrollY || 0),
  };
  setLastPosition(pos);
  // E também na memória do capítulo: é o que faz “virar a página e voltar”
  // cair no MESMO versículo (sem isso, voltava para o versículo 1).
  salvarPosicaoDoCapitulo(pos);
}

/** Agenda o salvamento (não grava a cada pixel de rolagem). */
function agendarPosicaoDeLeitura() {
  if (posicaoTimer) return;
  posicaoTimer = setTimeout(() => {
    posicaoTimer = null;
    guardarPosicaoDeLeitura();
  }, 500);
}

/**
 * Volta para onde a leitura estava neste capítulo.
 * Ordem: (1) memória do capítulo (onde a pessoa parou nele) e (2) a última
 * posição salva — que só vale se for deste mesmo livro + capítulo. Sem nada,
 * o capítulo abre do começo.
 */
function restaurarPosicaoDeLeitura(livro) {
  const pos = getPosicaoDoCapitulo(Number(livro.id), Number(estado.capitulo)) || getLastPosition();
  if (!pos || Number(pos.livro_id) !== Number(livro.id)) return;
  if (Number(pos.capitulo) !== Number(estado.capitulo)) return;
  requestAnimationFrame(() => {
    const alvo = pos.versiculo_id
      ? view.querySelector(`.versiculo[data-id="${pos.versiculo_id}"]`)
      : null;
    if (alvo) {
      alvo.scrollIntoView({ block: 'start' });
      window.scrollBy(0, -64); // desconta a barra do topo
    } else if (Number.isFinite(pos.scrollY)) {
      window.scrollTo({ top: pos.scrollY });
    }
  });
}

async function abrirLivro(livro, capitulo = 1, { novaEntrada = false } = {}) {
  const jaNoLeitor = rotaAtual().nome === 'leitor';
  // Salva onde a pessoa estava ANTES de mexer no capítulo (a posição usa o
  // capítulo atual — gravar depois guardaria o capítulo errado).
  if (jaNoLeitor) guardarPosicaoDeLeitura();
  estado.livro = livro;
  estado.capitulo = Math.max(1, Math.min(Number(livro.total_capitulos), Number(capitulo) || 1));
  // Primeira entrada do leitor empilha (voltar = tela anterior). Troca de
  // capítulo dentro do leitor SUBSTITUI — nunca leitor sobre leitor —, mas um
  // pulo por referência vindo de fora da gaveta (chips no fim do capítulo)
  // EMPILHA: o “voltar” precisa cair no capítulo de onde a referência foi aberta.
  const hash = `#/livro/${livro.id}/${estado.capitulo}`;
  if (jaNoLeitor && !novaEntrada) substituir(hash);
  else empilhar(hash);
  await renderLeitor();
}

async function renderLeitor() {
  // A leitura pode abrir sem passar pelo `render()` da rota (abrirLivro usa
  // empilhar + renderLeitor, por design). A guarda de saída precisa saber que
  // a tela desenhada é a LEITURA — é isso que impede o aviso de saída (e o
  // fechamento do app) de aparecer aqui dentro.
  marcarTelaDesenhada('leitor');
  const livro = estado.livro;
  if (!livro) {
    navegar('#/', { replace: true });
    return;
  }

  // O leitor pode abrir SEM passar pelo `render()` (abrirLivro usa empilhar +
  // renderLeitor, e empilhar não renderiza por design). Por isso o contexto de
  // leitura é aplicado aqui: tema da leitura salvo (kindle/dia/noite) no <html>
  // + a barra certa (sem baixar/verificar, com o botão de tema da leitura).
  // Sem isto, com o app no modo dia, o livro abria no claro em vez do kindle.
  aplicarTemaDeLeituraNaTela();
  atualizarBotoesDaBarra();

  view.replaceChildren(el('p', { class: 'vazio' }, 'Abrindo capítulo…'));
  const dados = await carregarCapitulo(livro.id, estado.capitulo);

  if (!dados?.versiculos?.length) {
    view.replaceChildren(
      el('div', { class: 'painel' },
        el('p', { class: 'painel__titulo' }, 'Capítulo indisponível offline'),
        el('p', { class: 'painel__texto' },
          navigator.onLine
            ? 'Este capítulo não está no servidor nem no pacote estático. Confirme o schema e o seed (npm run db:seed).'
            : 'Conecte-se à internet para abrir este capítulo.'),
      ),
    );
    return;
  }

  estado.versiculos = dados.versiculos;
  estado.origem = dados.origem || 'local';
  // (A posição de leitura NÃO é zerada aqui: quem cuida dela é
  // `guardarPosicaoDeLeitura`/`restaurarPosicaoDeLeitura` no fim deste método —
  // antes, esta linha apagava o versículo e a rolagem salvos.)

  definirTitulo({
    titulo: `${livro.nome} ${estado.capitulo}`,
    subtitulo: 'Leitura offline',
    voltar: true,
    onVoltar: voltarRotaComPainel,
  });

  // Progresso ANTES de pintar: a % do painel já sai atualizada. Grava no
  // IndexedDB (rápido) e sincroniza com o Supabase em segundo plano.
  let progresso = estado.progresso.get(Number(livro.id)) || null;
  try {
    progresso = {
      ...(await registrarProgresso({
        livro_id: livro.id,
        nome: livro.nome,
        abreviacao: livro.abreviacao,
        capitulo: estado.capitulo,
        totalCapitulos: livro.total_capitulos,
      })),
      atualizado_em: Date.now(),
    };
    estado.progresso.set(Number(livro.id), progresso);
  } catch (erro) {
    console.warn('[app] falha ao registrar progresso:', erro);
  }

  leitorAtual.ref = renderReader(view, {
    livro,
    capitulo: estado.capitulo,
    versiculos: estado.versiculos,
    favoritos: estado.favoritos,
    cores: estado.cores,
    capitulosConcluidos: Array.isArray(progresso?.capitulos_concluidos) ? progresso.capitulos_concluidos : [],
    onTapVersiculo: (versiculo, referencia) => sheet.abrir({ versiculo, referencia }),
    // Título de perícope: gaveta enxuta, só com “✝ Palavra”.
    onTapTitulo: (versiculo, referencia) => sheet.abrir({ versiculo, referencia, tipo: 'titulo' }),
    onCapituloConcluido: () => concluirCapitulo(),
    onCapituloDesmarcado: () => desmarcarCapitulo(),
    onMudarCapitulo: (delta) => irCapitulo(delta),
    onIrCapitulo: (numero) => irParaCapituloNumero(numero),
    // Referências do capítulo (chips no fim da leitura): pulo EMPILHA a rota.
    onAbrirReferencia: (destino) => irParaVersiculo(destino, { novaEntrada: true }),
  });

  // Referências do capítulo: chega depois (sem travar a leitura) e entra no
  // bloco no fim do capítulo — só se ainda estivermos neste capítulo.
  const capituloDasReferencias = Number(estado.capitulo);
  buscarReferenciasDoCapitulo(estado.versiculos)
    .then((lista) => {
      if (Number(estado.capitulo) !== capituloDasReferencias) return;
      if (Number(estado.livro?.id) !== Number(livro.id)) return;
      leitorAtual.ref?.definirReferencias?.(lista);
    })
    .catch(() => null);

  // Pré-carrega vizinhos do swipe.
  prefetchVizinhos(livro, estado.capitulo, 1);

  // Volta para onde a leitura estava NESTE capítulo (memória do capítulo →
  // posição salva): vale para retomar pelo “Continuar”, para voltar a um
  // capítulo (virar a página e voltar) e para recarga/atualização do app.
  restaurarPosicaoDeLeitura(livro);
  // E registra a posição atual deste capítulo — mantém a memória e o
  // “Continuar leitura” coerentes também quando o capítulo é novo (a gravação
  // vem depois do quadro de restauração, para não salvar o começo por engano).
  requestAnimationFrame(() => guardarPosicaoDeLeitura());
}

/** Fim do texto alcançado: o capítulo conta como lido (barra da Home). */
async function concluirCapitulo() {
  const livro = estado.livro;
  if (!livro) return;
  try {
    const reg = await registrarProgresso({
      livro_id: livro.id,
      nome: livro.nome,
      abreviacao: livro.abreviacao,
      capitulo: estado.capitulo,
      totalCapitulos: livro.total_capitulos,
      concluido: true,
    });
    estado.progresso.set(Number(livro.id), { ...reg, atualizado_em: Date.now() });
    if (!reg.jaEstava) toast(`Capítulo ${estado.capitulo} concluído`, 'ok');
  } catch (erro) {
    console.warn('[app] falha ao marcar capítulo como concluído:', erro);
  }
}

/** Desmarca o capítulo atual (a marcação manual é reversível). */
async function desmarcarCapitulo() {
  const livro = estado.livro;
  if (!livro) return;
  try {
    const reg = await registrarProgresso({
      livro_id: livro.id,
      nome: livro.nome,
      abreviacao: livro.abreviacao,
      capitulo: estado.capitulo,
      totalCapitulos: livro.total_capitulos,
      desmarcar: true,
    });
    estado.progresso.set(Number(livro.id), { ...reg, atualizado_em: Date.now() });
    toast(`Capítulo ${estado.capitulo} desmarcado`, 'info');
  } catch (erro) {
    console.warn('[app] falha ao desmarcar capítulo:', erro);
  }
}

/** Troca de capítulo (swipe, botões ou teclado). */
async function irCapitulo(delta) {
  const livro = estado.livro;
  if (!livro) return;
  const destino = Number(estado.capitulo) + Number(delta);

  if (destino < 1 || destino > Number(livro.total_capitulos)) {
    toast(delta > 0 ? 'Fim do livro' : 'Início do livro', 'info');
    const palco = leitorAtual.ref?.elemento;
    if (palco) {
      palco.classList.remove('leitor--saindo-esquerda', 'leitor--saindo-direita');
      palco.style.transform = '';
      palco.dataset.arrastando = 'false';
    }
    return;
  }

  guardarPosicaoDeLeitura(); // salva ONDE estava antes de virar o capítulo
  estado.capitulo = destino;
  // Substitui a entrada do leitor: o “voltar” cai na tela anterior (Home…),
  // em vez de ficar andando capítulo por capítulo.
  substituir(`#/livro/${livro.id}/${destino}`);
  await renderLeitor();
  window.scrollTo({ top: 0 });
}

/** Vai direto para um capítulo específico (seletor de capítulos). */
async function irParaCapituloNumero(numero) {
  const livro = estado.livro;
  if (!livro) return;
  const destino = Math.max(1, Math.min(Number(livro.total_capitulos), Number(numero) || 1));
  if (destino === Number(estado.capitulo)) return;
  guardarPosicaoDeLeitura(); // salva ONDE estava antes de pular de capítulo
  estado.capitulo = destino;
  substituir(`#/livro/${livro.id}/${destino}`);
  await renderLeitor();
  window.scrollTo({ top: 0 });
}

/**
 * Abre (ou apenas destaca) um versículo vindo de busca/similaridade/referência.
 * @param {object} versiculo item com livro_id/capitulo/id
 * @param {{ novaEntrada?: boolean }} opcoes
 *   novaEntrada=true EMPILHA a rota — usado no pulo por referência fora da
 *   gaveta (chips do fim do capítulo), para o “voltar” voltar ao capítulo de
 *   onde a pessoa clicou. Dentro da gaveta a rota SUBSTITUI a entrada da
 *   gaveta (ela já está no histórico esperando ser consumida).
 * @returns {Promise<boolean>} true se NAVEGOU (mudou de lugar) — quem chamou
 *   precisa saber para não mexer no histórico de novo.
 */
async function irParaVersiculo(versiculo, { novaEntrada = false } = {}) {
  if (!versiculo?.livro_id) return false;
  const livro = estado.livros.find((l) => Number(l.id) === Number(versiculo.livro_id));
  if (!livro) return false;

  const mesmoLugar =
    Number(livro.id) === Number(estado.livro?.id) && Number(versiculo.capitulo) === Number(estado.capitulo);
  if (!mesmoLugar) await abrirLivro(livro, versiculo.capitulo, { novaEntrada });
  destacarVersiculo(versiculo.id);
  return !mesmoLugar;
}

function destacarVersiculo(id) {
  const alvo = view.querySelector(`.versiculo[data-id="${id}"]`);
  if (!alvo) return;
  alvo.scrollIntoView({ behavior: 'smooth', block: 'center' });
  alvo.classList.add('versiculo--ativo');
  setTimeout(() => alvo.classList.remove('versiculo--ativo'), 2200);
}

// ---------------------------------------------------------------------------
// Tela: Favoritos
// ---------------------------------------------------------------------------
async function renderFavoritosView() {
  marcarTelaDesenhada('favoritos');
  definirTitulo({
    titulo: 'Meus favoritos',
    subtitulo: 'Versículos marcados no aparelho',
    voltar: true,
    onVoltar: voltarRotaComPainel,
  });

  view.replaceChildren(el('p', { class: 'vazio' }, 'Carregando favoritos…'));
  const favoritos = await listarFavoritos();
  await carregarFavoritosEmMemoria();
  limpar(view);

  if (!favoritos.length) {
    view.append(
      el('div', { class: 'painel' },
        el('p', { class: 'painel__titulo' }, 'Nenhum favorito ainda'),
        el('p', { class: 'painel__texto' },
          'Toque em qualquer versículo durante a leitura e use “★ Favoritar”. ' +
          'Os favoritos são gravados no aparelho (funciona offline) e sincronizados quando houver internet.'),
        el('button', {
          class: 'btn btn--tonal btn--full',
          type: 'button',
          onclick: () => navegar('#/'),
        }, 'Voltar aos livros'),
      ),
    );
    return;
  }

  view.append(el('div', { style: { display: 'flex', gap: '8px', marginBottom: '12px' } },
    el('button', {
      class: 'btn btn--tonal btn--small',
      type: 'button',
      onclick: async () => {
        const r = await sincronizarFavoritos();
        toast(`Sincronizado · enviados ${r.enviados} · recebidos ${r.recebidos}`, 'ok');
        renderFavoritosView();
      },
    }, 'Sincronizar agora'),
  ));

  const lista = el('div', { class: 'lista' });
  favoritos.forEach((f) => {
    lista.append(
      el('button', {
        class: 'item-lista',
        type: 'button',
        onclick: async () => {
          const livro = estado.livros.find((l) => Number(l.id) === Number(f.livro_id));
          if (livro) {
            await abrirLivro(livro, f.capitulo);
            destacarVersiculo(f.versiculo_id);
          } else {
            toast('Faça o download deste livro para abrir o versículo', 'info');
          }
        },
      },
        el('span', { class: 'item-lista__ref' }, f.referencia || `#${f.versiculo_id}`),
        el('span', { class: 'item-lista__texto' }, f.texto || ''),
        el('span', { class: 'item-lista__meta' },
          `${f.pendente ? 'aguardando sincronização · ' : ''}${f.cor || 'amarelo'} · ${formatarData(f.criado_em)}`),
      ),
    );
  });
  view.append(lista);
}

// ---------------------------------------------------------------------------
// Tela: Minhas Palavras (linha do tempo — data + Palavra lida)
// ---------------------------------------------------------------------------
async function renderPalavrasView() {
  marcarTelaDesenhada('palavras');
  definirTitulo({
    titulo: 'Minhas Palavras',
    subtitulo: 'Linha do tempo da sua leitura',
    voltar: true,
    onVoltar: voltarRotaComPainel,
  });

  view.replaceChildren(el('p', { class: 'vazio' }, 'Carregando Palavras…'));
  const palavras = await listarPalavras();
  estado.palavras = palavras; // mantém a lista atualizada para o painel
  limpar(view);

  if (!palavras.length) {
    view.append(
      el('div', { class: 'painel' },
        el('p', { class: 'painel__titulo' }, 'Nenhuma Palavra ainda'),
        el('p', { class: 'painel__texto' },
          'Toque em qualquer versículo durante a leitura e use “✝ Palavra”. ' +
          'Cada Palavra guarda a data em que foi lida e o texto — uma linha do tempo ' +
          'de quando você leu cada parte. Fica no aparelho (funciona offline) e ' +
          'sincroniza quando houver internet.'),
        el('button', {
          class: 'btn btn--tonal btn--full',
          type: 'button',
          onclick: () => navegar('#/'),
        }, 'Voltar aos livros'),
      ),
    );
    return;
  }

  view.append(el('div', { style: { display: 'flex', gap: '8px', marginBottom: '12px' } },
    el('button', {
      class: 'btn btn--tonal btn--small',
      type: 'button',
      onclick: async () => {
        const r = await sincronizarPalavras();
        toast(`Sincronizado · enviados ${r.enviados} · recebidos ${r.recebidos}`, 'ok');
        renderPalavrasView();
      },
    }, 'Sincronizar agora'),
  ));

  const lista = el('div', { class: 'lista' });
  palavras.forEach((p) => {
    lista.append(
      el('button', {
        class: 'item-lista',
        type: 'button',
        onclick: async () => {
          const livro = estado.livros.find((l) => Number(l.id) === Number(p.livro_id));
          if (livro) {
            await abrirLivro(livro, p.capitulo);
            destacarVersiculo(p.versiculo_id);
          } else {
            toast('Faça o download deste livro para abrir o versículo', 'info');
          }
        },
      },
        el('span', { class: 'item-lista__ref' }, p.referencia || `#${p.versiculo_id}`),
        el('span', { class: 'item-lista__texto' }, p.texto || ''),
        el('span', { class: 'item-lista__meta' },
          `${p.pendente ? 'aguardando sincronização · ' : ''}${formatarData(p.criado_em)}`),
      ),
    );
  });
  view.append(lista);
}

// ---------------------------------------------------------------------------
// Tela: Ajustes (download em lotes, chaves de IA, armazenamento)
// ---------------------------------------------------------------------------
async function renderAjustesView() {
  marcarTelaDesenhada('ajustes');
  definirTitulo({
    titulo: 'Ajustes',
    subtitulo: 'Preferências, download e diagnóstico',
    voltar: true,
    onVoltar: voltarRotaComPainel,
  });

  // Segredo do dono: 7 toques no TÍTULO “Ajustes” dentro do Painel Edge abrem/
  // fecham o modo avançado (antes ficava na linha “Versão 1.0.0”, que saiu da
  // tela). O painel é o novo “cabeçalho” visual do app.
  const tituloCabecalho = document.getElementById('edge-route-title');
  if (tituloCabecalho && tituloCabecalho.dataset.segredoAvancado !== 'true') {
    tituloCabecalho.dataset.segredoAvancado = 'true';
    let toques = 0;
    let relogio = null;
    tituloCabecalho.addEventListener('click', () => {
      if (rotaAtual().nome !== 'ajustes') return; // só vale na tela de Ajustes
      toques += 1;
      clearTimeout(relogio);
      relogio = setTimeout(() => { toques = 0; }, 900);
      if (toques >= 7) {
        toques = 0;
        const novo = !getPrefs().modoAvancado;
        setPref('modoAvancado', novo);
        toast(novo ? 'Modo avançado ativado' : 'Modo avançado desativado', 'info');
        renderAjustesView();
      }
    });
  }

  // Os Ajustes (IA, diagnóstico, Supabase) só são baixados quando abertos —
  // quem lê a Bíblia não carrega esse código.
  let renderAjustes;
  try {
    ({ renderAjustes } = await import('./components/Settings.js'));
  } catch (erro) {
    console.warn('[app] não foi possível abrir os Ajustes:', erro);
    return;
  }
  if (rotaAtual().nome !== 'ajustes') return; // saiu da tela enquanto baixava

  // O selo da build em uso é buscado na hora (se ainda não temos) para o painel
  // “Atualização do app” já mostrar QUAL versão está rodando aqui.
  if (!seloDaBuild) await verificarVersaoDoServidor().catch(() => null);

  renderAjustes(view, {
    // Chamado pelo painel “Conexão Supabase” após salvar/testar com sucesso.
    onSupabaseConfigurado: async () => {
      try {
        estado.livros = await listarLivros({ forceRemote: true });
        await Promise.all([carregarProgresso(), carregarFavoritosEmMemoria(), carregarLivrosProntos()]);
        toast(`Supabase conectado · ${estado.livros.length} livros no catálogo`, 'ok');
      } catch (erro) {
        toast(`Conectado, mas falhou ao carregar: ${erro?.message || erro}`, 'erro');
      }
    },
    onAtualizar: () => atualizarBotaoBaixar(),
    // Selo da build em uso (o primeiro lugar a olhar quando “o problema
    // continua”: pode ser o app antigo em cache antes de a atualização entrar).
    // Buscado na hora, se ainda não temos.
    buildAtual: seloDaBuild || '—',
    atualizacaoPendente: recargaPendente,
    // Diagnóstico: os últimos “voltar” decididos (tela + ação). Se um dia o
    // “aperte novamente” aparecer onde não devia, aqui está o rastro.
    ultimosVoltares: [...ULTIMOS_VOLTARES],
  });
}

/** Painel do dono — o componente só é baixado quando a rota é aberta. */
async function renderPainelView() {
  marcarTelaDesenhada('painel');
  let renderPainel;
  try {
    ({ renderPainel } = await import('./components/Painel.js'));
  } catch (erro) {
    console.warn('[app] não foi possível abrir o painel:', erro);
    return;
  }
  if (rotaAtual().nome !== 'painel') return; // saiu da tela enquanto baixava

  painelAtual = renderPainel(view, {
    onConfiguracoes: () => navegar('#/ajustes'),
    onSair: () => {
      atualizarBotoesDeAdmin();
      // Continua na rota do painel: como a senha saiu deste aparelho, o que
      // aparece é a tela de login do painel (nada de cair no app).
      render();
    },
    aoAtualizar: async () => {
      atualizarBotoesDeAdmin();
      if (!gateLiberado && temPainelLocal()) {
        // O dono acabou de entrar: libera este aparelho e segue para o app.
        const liberado = await autoAprovarSeAdmin().catch(() => false);
        if (liberado) {
          gateLiberado = true;
          atualizarBotoesDeAdmin();
          mostrarApp();
          iniciarApp().catch(() => null);
        }
      }
      render();
    },
  });
}

// ---------------------------------------------------------------------------
// Render / roteamento
// ---------------------------------------------------------------------------
function render() {
  const rota = rotaAtual();

  // Tela desenhada: rota no <main> (largura do CSS por [data-rota]), marca de
  // diagnóstico (?debug=1) e a guarda de saída (“aperte novamente para sair”),
  // que só vale nas telas sem para onde voltar (Home · Painel · autorização).
  // `continuar` abre a leitura — a tela que conta é “leitor”.
  marcarTelaDesenhada(rota.nome === 'continuar' ? 'leitor' : rota.nome);

  // Destroi listeners do componente anterior (swipe/teclado/painel/portaria).
  leitorAtual.ref?.destruir?.();
  leitorAtual.ref = null;
  painelAtual?.destruir?.();
  painelAtual = null;
  gateAtual?.destruir?.();
  gateAtual = null;

  // Barra de fonte: disponível nas telas do app (Home, leitura, favoritos…).
  // Fica escondida no bloqueio e nas telas “de dono” (painel e Configurações
  // técnicas), onde não há texto de leitura para ajustar.
  const rail = document.getElementById('font-rail');
  if (rail) {
    rail.hidden = ['painel', 'ajustes'].includes(rota.nome);
    railFlutuante?.atualizar?.();
  }

  // Tema da LEITURA vale só na tela de leitura (o app/painel seguem o tema do
  // app) e a barra é ajustada de uma vez só: dentro do livro, sem baixar/verificar.
  aplicarTemaDeLeituraNaTela();
  atualizarBotoesDaBarra();
  aplicarRecargaPendente(); // atualização que esperou a leitura terminar
  fecharMenuTemaLeitura(); // trocar de tela fecha o menu dos temas
  fecharSumario({ semVoltarNoHistorico: true }); // ... e o sumário (render não mexe no histórico)

  // Portaria: enquanto este aparelho não estiver liberado, nada do app
  // aparece — exceto a rota #/painel, para o dono entrar e liberar aparelhos.
  if (!gateLiberado && rota.nome !== 'painel') {
    if (rail) rail.hidden = true;
    mostrarCabecalho(false); // tela de bloqueio: sem a alça do painel
    atualizarBotoesDeAdmin();
    // A tela de autorização também é raiz: não há para onde voltar dentro do
    // app, então o “aperte novamente para sair” vale aqui.
    marcarTelaDesenhada('gate');
    gateAtual = renderGate(view, {
      estado: estadoGate,
      onAbrirCodigo: () => abrirCodigoAcesso({ modo: 'entrar' }),
      onLiberado: (novo) => {
        estadoGate = novo;
        gateLiberado = true;
        atualizarBotoesDeAdmin();
        mostrarApp();
        iniciarApp().catch((erro) => console.error('[app] falha ao iniciar após liberação:', erro));
      },
    });
    return;
  }

  // Painel do administrador (a senha fica só neste aparelho). Sem “‹”: o painel
  // é uma tela por URL (/painel) — o “voltar” sairia do painel para dentro do
  // app, o que não faz sentido (para sair, use “Sair do painel”).
  if (rota.nome === 'painel') {
    mostrarCabecalho(true);
    definirTitulo({
      titulo: 'Painel',
      subtitulo: 'Administração e acessos',
      voltar: false,
    });
    renderPainelView();
    return;
  }

  // As Configurações técnicas são exclusivas do dono (via painel).
  if (rota.nome === 'ajustes' && !temPainelLocal()) {
    navegar('#/', { replace: true });
    return;
  }

  if (rota.nome === 'leitor' && rota.livroId) {
    const livro = estado.livros.find((l) => Number(l.id) === Number(rota.livroId));
    if (livro) {
      estado.livro = livro;
      estado.capitulo = Math.max(1, Math.min(Number(livro.total_capitulos), rota.capitulo || 1));
      renderLeitor(); // abriu ou recarregou aqui: volta à posição do capítulo
      return;
    }
  }

  if (rota.nome === 'ajustes') {
    renderAjustesView();
    return;
  }

  if (rota.nome === 'favoritos') {
    renderFavoritosView();
    return;
  }

  if (rota.nome === 'palavras') {
    renderPalavrasView();
    return;
  }

  if (rota.nome === 'continuar') {
    const ultima = ultimaLeitura();
    if (ultima) {
      abrirLivro(ultima.livro, ultima.capitulo);
      return;
    }
    navegar('#/', { replace: true });
    return;
  }

  renderHomeView();
}

/** Selo da build publicado no servidor (dist/version.json). */
let seloDaBuild = null;

/**
 * Compara o selo da build em uso com o do servidor. Se o servidor tiver uma
 * build nova, recarrega o app — garante atualização mesmo com o PWA “vivo” em
 * memória ou servido por cache. Silencioso: sem rede, segue offline normal.
 */
// ---------------------------------------------------------------------------
// Recarga por atualização: NUNCA no meio da leitura. Se uma build nova chegou
// enquanto o usuário está lendo, a recarga fica pendente e acontece quando ele
// sai do livro — assim ninguém perde a posição nem vê a cruz do zero sem querer.
// ---------------------------------------------------------------------------
let recargaPendente = false;

function recarregarQuandoDer() {
  if (estaLendo()) {
    if (!recargaPendente) {
      recargaPendente = true;
      toast('Atualização do app pronta — aplico quando você sair da leitura', 'info', 3600);
    }
    return;
  }
  window.location.reload();
}

/** Chamado a cada render: aplica a recarga que ficou pendente fora da leitura. */
function aplicarRecargaPendente() {
  if (estaLendo()) return;
  if (recargaPendente) {
    recargaPendente = false;
    window.location.reload();
  }
  aplicarRecargaAdiada(); // atualização do Service Worker que esperou a leitura
}

/** Selo da build já aplicada (evita recarregar em laço pelo mesmo selo). */
const CHAVE_BUILD_APLICADA = 'biblia.buildAplicada';

async function verificarVersaoDoServidor({ recarregar = false } = {}) {
  try {
    const base = import.meta.env.BASE_URL || '/';
    // O `?b=` fura o cache do CDN: sem ele, dois nós de borda podiam devolver
    // selos diferentes e o app recarregava “do nada” a cada volta ao app.
    const url = `${base}version.json?b=${Date.now()}`.replace('//', '/');
    const resposta = await fetch(url, { cache: 'no-store' });
    if (!resposta.ok) return;
    const { build } = await resposta.json();
    if (!build) return;
    if (!seloDaBuild) {
      seloDaBuild = build;
      return;
    }
    if (!recarregar || build === seloDaBuild) return;
    // Atualização de verdade: aplica UMA vez por selo (nada de laço).
    const jaAplicada = Number(localStorage.getItem(CHAVE_BUILD_APLICADA) || 0);
    if (jaAplicada === Number(build)) {
      seloDaBuild = build; // já aplicamos esta build: não insiste
      return;
    }
    // O Service Worker pode ter pedido a mesma recarga antes. Uma por sessão
    // basta — evita o efeito “f5” repetido quando o selo/controlador oscila.
    if (recargaAutomaticaJaFeita()) {
      seloDaBuild = build;
      return;
    }
    try {
      localStorage.setItem(CHAVE_BUILD_APLICADA, String(build));
    } catch {
      /* sem espaço no aparelho: segue */
    }
    marcarRecargaAutomatica();
    recarregarQuandoDer();
  } catch {
    /* sem rede ou sem selo — segue offline normalmente */
  }
}

/**
 * Painel de diagnóstico (abrir com `?debug=1`): barrinha fixa com a largura do
 * viewport, o estado da media query de 720px, a rota atual, o selo da build e
 * se o Service Worker está controlando a página. Serve para conferir no
 * aparelho qual build/layout está ativo — sem DevTools.
 */
function ativarDebugSePedido() {
  if (!new URLSearchParams(location.search).has('debug')) return;
  const texto = () => {
    const raiz = document.documentElement;
    const btn = document.getElementById('btn-tema-leitura');
    return `larg ${window.innerWidth}px · vis ${Math.round(window.visualViewport?.width || 0)}px`
      + ` · mq720 ${window.matchMedia?.('(min-width: 720px)').matches ? 'sim' : 'não'}`
      + ` · rota ${view.dataset.rota || '?'} · build ${seloDaBuild ?? '—'}`
      + ` · ${navigator.serviceWorker?.controller ? 'sw ativo' : 'sem sw'}`
      + ` · tema ${raiz.dataset.tema || '—'} · leitura ${raiz.dataset.leitura || '—'}`
      + ` · botão-livro ${btn && !btn.hidden ? 'visível' : 'oculto'}`;
  };
  const barra = el('div', { class: 'debug-bar' }, texto());
  document.body.append(barra);
  setInterval(() => { barra.textContent = texto(); }, 1000);
  window.addEventListener('resize', () => { barra.textContent = texto(); });
}

// ---------------------------------------------------------------------------
// Eventos globais
// ---------------------------------------------------------------------------
function ligarEventos() {
  // Rotas: `hashchange` (link direto/URL editada) e `popstate` (voltar do sistema).
  window.addEventListener('hashchange', () => render());
  window.addEventListener('popstate', (evento) => nav.aoPop(evento));
  // Depois de CADA “voltar”: se a trilha ficou no fim com uma tela que tem para
  // onde voltar, o piso é reposto na hora (auto-cura) — o próximo toque nunca
  // pode cair fora do app (é isso que o fecha no Android; itens 73/75/76).
  window.addEventListener('popstate', () => garantirPisoDaTrilha());
  document.addEventListener('biblia:voltar', voltarNoApp);

  // Instalação do PWA (src/utils/install.js): marca o <html> para o CSS de
  // “standalone” (<html data-instalado="true">) e re-renderiza os Ajustes
  // quando o estado muda (prompt disponível / app instalado).
  document.documentElement.dataset.instalado = estaInstalado() ? 'true' : 'false';
  aoMudarInstalacao(() => {
    document.documentElement.dataset.instalado = estaInstalado() ? 'true' : 'false';
    atualizarBotaoBaixar();
    if (rotaAtual().nome === 'ajustes') renderAjustesView();
  });

  // Build nova publicada? Marca para recarregar (fora da leitura) quando o app
  // volta ao primeiro plano — e, ao sair de cena, guarda onde a leitura parou.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') verificarVersaoDoServidor({ recarregar: true });
    else guardarPosicaoDeLeitura();
  });
  window.addEventListener('scroll', agendarPosicaoDeLeitura, { passive: true });
  window.addEventListener('pagehide', guardarPosicaoDeLeitura);

  // Recarga (atualização) só fora da leitura: se estiver lendo, fica adiada.
  definirGuardaDeRecarga(() => !estaLendo());

  document.getElementById('btn-tema')?.addEventListener('click', () => {
    // Dentro do livro quem manda é o tema da LEITURA: mesmo que a troca das
    // ações do painel falhe por qualquer motivo, este botão abre o menu dos
    // três temas (dia · noite · kindle) — nunca “só dia/noite” dentro do livro.
    if (['leitor', 'continuar'].includes(rotaAtual().nome)) {
      executarComPainelFechado(() =>
        alternarMenuTemaLeitura(document.getElementById('edge-trigger')));
      return;
    }
    executarComPainelFechado(() => {
      const paraDia = estado.tema === 'noite';
      aplicarTema(paraDia ? 'dia' : 'noite');
      toast(paraDia ? 'Modo dia' : 'Modo noite', 'info', 1400);
    });
  });

  // Dentro do livro: o botão do painel abre os 3 temas de leitura
  // (☀ dia · 🌙 noite · 📖 kindle) — escolha direta, sem sair da página.
  document.getElementById('btn-tema-leitura')?.addEventListener('click', () => {
    executarComPainelFechado(() =>
      alternarMenuTemaLeitura(document.getElementById('edge-trigger')));
  });

  // Dentro do livro: o botão do sumário abre a lista de TODOS os capítulos do
  // livro, com o título principal de cada um e a setinha para expandir os demais.
  document.getElementById('btn-capitulos')?.addEventListener('click', () => {
    executarComPainelFechado(() => {
      abrirSumario().catch((erro) => {
        console.warn('[app] falha ao abrir o sumário:', erro);
        toast('Não foi possível abrir o sumário agora', 'erro');
      });
    });
  });

  // Ação única: instalar / baixar / verificar (depende do estado).
  document.getElementById('btn-baixar')?.addEventListener('click', () => {
    executarComPainelFechado(() => {
      tocarBaixar().catch((erro) => {
        console.warn('[app] falha no botão baixar/verificar:', erro);
        toast('Não foi possível concluir agora', 'erro');
      });
    });
  });

  document.getElementById('btn-font-up')?.addEventListener('click', () => {
    aplicarFonte(estado.fonte + 1);
    document.getElementById('font-rail')?.setAttribute('data-ativo', 'true');
  });
  document.getElementById('btn-font-down')?.addEventListener('click', () => {
    aplicarFonte(estado.fonte - 1);
    document.getElementById('font-rail')?.setAttribute('data-ativo', 'true');
  });

  // Barra de fonte: arrastar (vertical/lateral), encostar na borda e puxar a alça.
  railFlutuante = ativarRailFlutuante(document.getElementById('font-rail'));

  // Painel Edge: alça discreta no canto inferior direito, ações e ordem pessoal.
  // A barra de fonte continua sendo um controle separado no lado direito.
  painelEdge = criarPainelEdge({ voltarNoHistorico });

  window.addEventListener('online', () => {
    sincronizarDadosRemotos().catch(() => null);
    atualizarCodigoEmSegundoPlano().catch(() => null);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      // Sem redesenhar a Home: voltar de outra aba não pode fazer a lista
      // pular para o topo. Os dados em memória continuam atualizados.
      sincronizarDadosRemotos({ redesenhar: false }).catch(() => null);
      atualizarCodigoEmSegundoPlano().catch(() => null);
    }
  });

  // Atalhos que antes eram inseridos na App Bar agora já vivem no Painel Edge.
  // O handler fecha o painel pelo histórico e só então navega — a tela de
  // destino entra como uma camada nova, e o “voltar” continua previsível.
  document.getElementById('btn-favoritos')?.addEventListener('click', () => {
    executarComPainelFechado(() => navegar('#/favoritos'));
  });

  document.getElementById('btn-palavras')?.addEventListener('click', () => {
    executarComPainelFechado(() => navegar('#/palavras'));
  });

  // Código de acesso: fica visível fora da leitura e depois da portaria.
  document.getElementById('btn-codigo')?.addEventListener('click', () => {
    executarComPainelFechado(() => abrirCodigoAcesso());
  });
}

// ---------------------------------------------------------------------------
// Portaria + painel: helpers de UI (ações do painel, sino e splash)
// ---------------------------------------------------------------------------
/** Ações do app: o link principal mostra SÓ a Bíblia — nem para o dono existe
 *  botão de administração aqui. O painel abre pela URL `#/painel` (ou pelo link
 *  da tela de acesso); Ajustes só pelo painel. Aqui cuidamos apenas de
 *  favoritos/Palavras (recursos de leitura) e do sino do dono. */
function atualizarBotoesDeAdmin() {
  // Ações do app: quem decide o que aparece é `atualizarBotoesDaBarra`
  // (dentro do livro some o baixar/verificar e entra o tema da leitura).
  atualizarBotoesDaBarra();
  const btnFavoritos = document.getElementById('btn-favoritos');
  if (btnFavoritos) btnFavoritos.hidden = !gateLiberado;
  const btnPalavras = document.getElementById('btn-palavras');
  if (btnPalavras) btnPalavras.hidden = !gateLiberado;
  painelEdge?.atualizarContagem?.();

  if (!temPainelLocal() && sinoTimer) {
    clearInterval(sinoTimer);
    sinoTimer = null;
  }
}

/** Sino do dono: avisa no título/toast quando há aparelhos aguardando. */
function iniciarSinoDoPainel() {
  if (!temPainelLocal() || sinoTimer) return;
  const verificar = async () => {
    try {
      const r = await painelResumo();
      document.title = r.pendentes > 0 ? `(${r.pendentes}) Bíblia ARC` : 'Bíblia ARC — Leitura Offline';
      if (r.pendentes > 0 && r.pendentes !== sinoUltimoPendentes) {
        sinoUltimoPendentes = r.pendentes;
        toast(`${r.pendentes} aparelho(s) aguardando liberação no painel`, 'info', 4200);
      }
    } catch {
      /* sem rede/token — silencioso */
    }
  };
  verificar();
  sinoTimer = setInterval(verificar, 20000);
}

/**
 * Portaria: a tela de “Acesso restrito” aparece sem a alça do Painel Edge.
 * Não existe mais cabeçalho; quem manda na disponibilidade do painel é esta
 * função, chamada no boot, na liberação e no render da portaria.
 */
function mostrarCabecalho(mostrar) {
  painelEdge?.definirDisponivel?.(Boolean(mostrar));
  if (!mostrar) {
    painelEdge?.fechar?.({ imediato: true, semVoltarNoHistorico: true });
  }
}

/** Revela o app (tira o splash) — usado no fluxo normal e no da portaria. */
function mostrarApp() {
  const splash = document.getElementById('app-splash');
  const app = document.getElementById('app');
  if (app) app.hidden = false;
  if (splash) {
    splash.style.opacity = '0';
    setTimeout(() => splash.remove(), 300);
  }
}

// ---------------------------------------------------------------------------
// Dados locais (IndexedDB) — começam ANTES da portaria
//
// A checagem de acesso é uma ida à rede; livros/progresso/favoritos são
// leituras locais. Rodando as duas juntas, o app abre sem esperar uma pela
// outra (a portaria só decide o que mostrar no fim).
// ---------------------------------------------------------------------------
let dadosLocais = null;
function prepararDadosLocais() {
  if (!dadosLocais) {
    dadosLocais = Promise.all([
      listarLivros()
        .then((livros) => { estado.livros = livros; })
        .catch((erro) => {
          console.warn('[app] falha ao listar livros:', erro);
          estado.livros = [];
        })
        .then(() => carregarLivrosProntos()), // precisa dos livros carregados
      carregarProgresso(),
      carregarFavoritosEmMemoria(),
      carregarPalavrasEmMemoria(),
      estadoSalvo().then((baixado) => { estado.download = baixado; }).catch(() => null),
      verificarDownload().catch(() => null),
    ]);
  }
  return dadosLocais;
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
async function iniciar() {
  carregarPreferencias();
  // Antes de qualquer favorito/progresso: se há um código salvo, o user_id
  // dele manda (identidade de recuperação).
  aplicarIdentidadeLocalDoCodigo();
  ligarEventos();

  // Marca esta entrada do histórico como raiz do app: garante que o botão “‹”
  // e o botão físico do Android nunca saiam do PWA por engano.
  nav.marcarRaiz();

  // PWA: Service Worker (Cache-First para assets estáticos)
  registrarServiceWorker().then((reg) => {
    document.documentElement.dataset.sw = reg ? 'registrado' : 'indisponivel';
  });

  // Selo inicial da build (detecta publicação nova quando o app voltar à tela).
  verificarVersaoDoServidor();
  ativarDebugSePedido();

  // Gesto “puxar do topo para atualizar” (substitui o pull-to-refresh nativo).
  ativarPullRefresh();

  // Dados locais começam JÁ, em paralelo com a portaria (rede).
  prepararDadosLocais();

  // Nunca mais de 2,5 s de cruz: se algo demorar (rede/IndexedDB), o app aparece
  // com a Home em “carregando” e os livros entram sozinhos quando ficarem prontos.
  setTimeout(() => mostrarApp(), 2500);

  // --------------------------------------------------------------- portaria
  // Soft gate (services/gate.js): só aparelhos liberados entram; o dono que já
  // tem a senha do painel aprova o próprio aparelho automaticamente.
  // Já esteve liberado neste aparelho? Abre o app NA HORA — a portaria é
  // revalidada em segundo plano (se revogarem o acesso, a tela volta sozinha).
  // Sem isto, a cruz de abertura esperava a rede do Supabase (chegava a 15 s!).
  const lembrado = acessoLembrado();
  if (lembrado && lembrado.status === 'permitido') {
    estadoGate = { ...lembrado };
    gateLiberado = true;
    revalidarPortaria();
    // Renova o último acesso da conta em segundo plano (não atrasa a abertura).
    atualizarCodigoEmSegundoPlano({ forcar: true }).catch(() => null);
  } else {
    // Um código válido também é uma credencial de acesso: se o aparelho tem
    // um código salvo, ele pode liberar a portaria sem esperar aprovação.
    const [portaria, codigo] = await Promise.all([
      verificarAcesso().then((valor) => ({ ok: true, valor })).catch((erro) => ({ ok: false, erro })),
      validarCodigoAcesso({ forcar: true }).then((valor) => ({ ok: true, valor })).catch((erro) => ({ ok: false, erro })),
    ]);

    if (codigo.ok && codigo.valor?.ok) {
      estadoGate = { status: 'permitido' };
      gateLiberado = true;
      revalidarPortaria();
    } else {
      try {
        if (!portaria.ok) throw portaria.erro;
        estadoGate = portaria.valor;
        if (estadoGate.status === 'pendente' && temPainelLocal()) {
          const liberado = await autoAprovarSeAdmin().catch(() => false);
          if (liberado) estadoGate = { ...estadoGate, status: 'permitido' };
        }
      } catch (erro) {
        console.warn('[app] portaria indisponível:', erro);
        estadoGate = { status: 'sem-gate' };
      }
      gateLiberado = estadoGate.status === 'permitido' || estadoGate.status === 'sem-gate';
    }
  }

  if (!gateLiberado) {
    mostrarApp();
    atualizarBotoesDeAdmin();
    render(); // desenha a tela “Acesso restrito”
    iniciarSinoDoPainel();
    return;
  }

  await iniciarApp();
}

/**
 * Revalida a portaria em segundo plano e aplica o resultado quando chegar.
 *
 * Cuidado: o app abre na hora com o estado LEMBRADO. Se a revalidação responder
 * “não liberado” por um tropeço (troca de IP/rede, registro novo), o dono não
 * pode ser jogado na tela de acesso — antes disso, (1) tenta uma vez mais e
 * (2) se for o aparelho do dono, aprova a si mesmo de novo.
 */
function revalidarPortaria() {
  const conferir = async (tentativa) => {
    let novo = null;
    try {
      novo = await verificarAcesso();
    } catch {
      return; // sem resposta: mantém o acesso como está
    }
    if (!novo) return;
    estadoGate = novo;
    if (novo.status === 'permitido' || novo.status === 'sem-gate') return;

    if (tentativa === 1) {
      await new Promise((resolver) => setTimeout(resolver, 1500));
      return conferir(2); // pode ter sido só um tropeço
    }

    const aprovado = await autoAprovarSeAdmin().catch(() => false);
    if (aprovado) return; // o próprio dono liberou de novo

    if (gateLiberado) {
      gateLiberado = false; // aí sim: o acesso caiu de verdade
      atualizarBotoesDeAdmin();
      render();
    }
  };
  conferir(1).catch(() => null);
}

/** Inicialização normal (depois que a portaria libera o aparelho). */
/**
 * Aplica a chave de IA compartilhada (a portaria só entrega para aparelho
 * aprovado). O dono manda: se ele colou uma chave própria, a dele continua
 * valendo — a do site entra como reserva (ou principal, se não houver outra).
 */
async function aplicarChaveIA() {
  const remotas = await buscarChavesIA();
  if (remotas == null) return; // não deu para consultar: mantém como está
  // Chave do site que saiu do servidor (ex.: provedor removido) sai daqui também.
  const vindas = new Set(remotas.map((r) => r.provedor));
  listarChaves()
    .filter((k) => k.origem === 'servidor' && !vindas.has(k.provedor))
    .forEach((k) => removerChave(k.id));
  if (!remotas.length) return;
  for (const remota of remotas) {
    // Uma chave por PROVEDOR: se já veio do servidor, só mantém atualizada.
    const doServidor = listarChaves().find(
      (k) => k.origem === 'servidor' && k.provedor === remota.provedor,
    );
    if (doServidor) {
      const modelo = remota.modelo || doServidor.modelo;
      if (doServidor.apiKey !== remota.chave || doServidor.modelo !== modelo) {
        atualizarChave(doServidor.id, {
          provedor: remota.provedor,
          apiKey: remota.chave,
          modelo,
          status: 'desconhecida',
        });
      }
      continue;
    }
    adicionarChave({
      provedor: remota.provedor,
      apiKey: remota.chave,
      modelo: remota.modelo || undefined,
      papel: 'backup',
      nome: `${(PROVEDORES[remota.provedor] || {}).nome || remota.provedor} (do site)`,
      origem: 'servidor',
    });
  }
}

async function iniciarApp() {
  // Chave de IA do site (não bloqueia a abertura do app nem falha o boot).
  aplicarChaveIA().catch(() => null);

  // Troca de edição do texto (ex.: ARC 2009 → ARC 1948): o IndexedDB já migrou ao
  // abrir o banco (v1→v2); aqui limpamos também os caches do Service Worker para
  // o app não continuar servindo capítulos da edição antiga.
  if (await textoPrecisaRevalidar().catch(() => false)) {
    await falarComSw({ type: 'CLEAR_ALL' }, { timeout: 4000 }).catch(() => null);
    await marcarTextoRevalidado().catch(() => null);
    toast('Texto atualizado para a edição 1948 (CCB) — recarregando o conteúdo', 'info', 5000);
  }

  // Livros, progresso, favoritos, livros prontos e o estado do download já
  // começaram em paralelo com a portaria (ver `prepararDadosLocais`).
  await prepararDadosLocais();

  mostrarCabecalho(true);
  mostrarApp();

  // Rota inicial: permite abrir direto em #/livro/43/3 (deep link do manifesto).
  render();

  // Código de acesso: garante que este aparelho liberado tenha o seu (e renova
  // o último acesso da conta em segundo plano). Não bloqueia a abertura.
  atualizarCodigoEmSegundoPlano({ forcar: false }).catch(() => null);

  if (!swPronto()) {
    console.info('[app] Service Worker ainda não controla a página (primeira visita).');
  }

  // Favoritos, Palavras e progresso do perfil — em segundo plano; quando
  // chegam, a Home se atualiza sozinha.
  sincronizarDadosRemotos().catch(() => null);

  // Ações de administrador + sino de pedidos + ações do Painel Edge.
  atualizarBotaoBaixar();
  atualizarBotoesDeAdmin();
  iniciarSinoDoPainel();
}

iniciar().catch((erro) => {
  console.error('[app] falha na inicialização:', erro);
  const splash = document.getElementById('app-splash');
  const titulo = splash?.querySelector('.splash__title');
  if (titulo) titulo.textContent = 'Falha ao iniciar';
});
