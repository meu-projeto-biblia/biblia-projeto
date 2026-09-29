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
import { renderAjustes } from './components/Settings.js';
import { criarBottomSheet } from './components/BottomSheet.js';
import {
  listarLivros,
  carregarCapitulo,
  prefetchVizinhos,
  buscarNoTexto,
  buscarReferencias,
  sincronizarFavoritos,
  registrarProgresso,
  listarFavoritos,
  alternarFavorito,
  definirCorDoVersiculo,
} from './services/bibliaService.js';
import { listarProgresso, salvarProgresso, getMeta, textoPrecisaRevalidar, marcarTextoRevalidado } from './services/localDb.js';
import {
  iniciarDownload,
  apagarConteudoLocal,
  estadoSalvo,
  verificarDownload,
  descreverEstado,
} from './utils/downloader.js';
import { registrarServiceWorker, swPronto, falarComSw } from './utils/registerSw.js';
import { criarNavegacao } from './utils/historico.js';
import { aoMudarInstalacao, estaInstalado } from './utils/install.js';
import { ativarPullRefresh } from './utils/pullRefresh.js';
import { renderGate } from './components/Gate.js';
import { renderPainel } from './components/Painel.js';
import { verificarAcesso, temPainelLocal, autoAprovarSeAdmin, painelResumo } from './services/gate.js';
import { getPrefs, setPref, getLastPosition, setLastPosition, getUserId } from './utils/device.js';
import { el, limpar, definirTitulo, toast, numeroBr, formatarData } from './utils/dom.js';

const FONTE_MIN = 14;
const FONTE_MAX = 30;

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
  progresso: new Map(),
  prontos: new Set(),
  busca: '',
  resultadosBusca: null,
  testamento: 'TODOS',
  visualizacao: 'grade',
  fonte: 18,
  kindle: false,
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
});

// ---------------------------------------------------------------------------
// Preferências (LocalStorage) — Modo Kindle e tamanho da fonte
// ---------------------------------------------------------------------------
function carregarPreferencias() {
  const prefs = getPrefs();
  estado.fonte = Number(prefs.fonte || 18);
  estado.kindle = Boolean(prefs.kindle);
  estado.testamento = prefs.testamento || 'TODOS';
  estado.visualizacao = prefs.visualizacao === 'lista' ? 'lista' : 'grade';
  aplicarFonte(estado.fonte, { salvar: false });
  aplicarKindle(estado.kindle, { salvar: false });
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

function aplicarKindle(ativo, { salvar = true } = {}) {
  estado.kindle = Boolean(ativo);
  document.documentElement.dataset.kindle = String(estado.kindle);
  const botao = document.getElementById('btn-kindle');
  if (botao) botao.setAttribute('aria-pressed', String(estado.kindle));
  if (salvar) setPref('kindle', estado.kindle);
}

// ---------------------------------------------------------------------------
// Indicador de conexão (offline-first: mostra de onde vem o conteúdo)
// ---------------------------------------------------------------------------
function atualizarChipConexao(extra = '') {
  const chip = document.getElementById('offline-chip');
  const rotulo = document.getElementById('offline-chip-label');
  if (!chip || !rotulo) return;
  const on = navigator.onLine;
  chip.dataset.state = on ? 'online' : 'offline';
  rotulo.textContent = on ? `Online${extra ? ` · ${extra}` : ''}` : 'Offline';
  chip.title = on
    ? 'Conectado — o app sincroniza favoritos e busca capítulos novos'
    : 'Sem internet — leitura e favoritos continuam funcionando neste aparelho';
}

// ---------------------------------------------------------------------------
// Dados derivados (progresso por livro + livros já baixados)
// ---------------------------------------------------------------------------
async function carregarProgresso() {
  const regs = await listarProgresso();
  // Modelos antigos (“posição mais distante” / “capítulos abertos”): zera a
  // contagem para o modelo “capítulos concluídos” — o registro antigo não sabe
  // o que foi lido de verdade. A posição (`capitulo`) permanece para o
  // “Continuar leitura”; a barra volta a subir só com leituras reais.
  for (const reg of regs) {
    if (Array.isArray(reg.capitulos_concluidos)) continue;
    reg.capitulos_concluidos = [];
    reg.capitulos_lidos = 0;
    reg.porcentagem = 0;
    delete reg.capitulo_max;
    delete reg.capitulos_visitados;
    // eslint-disable-next-line no-await-in-loop
    await salvarProgresso(reg).catch(() => null);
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
  const hash = (location.hash || '#/').replace(/^#/, '');
  const partes = hash.split('/').filter(Boolean);
  if (!partes.length) return { nome: 'home' };
  if (partes[0] === 'livro') {
    return { nome: 'leitor', livroId: Number(partes[1]), capitulo: Number(partes[2] || 1) };
  }
  if (partes[0] === 'favoritos') return { nome: 'favoritos' };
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

// A gaveta inferior participa do “voltar”: fecha primeiro, sem sair da tela.
nav.registrarCamada({
  fechar: () => {
    if (!sheet.estaAberto()) return false;
    sheet.fechar(); // a própria gaveta desfaz sua entrada no histórico
    return true;
  },
  fecharViaHistorico: () => {
    if (!sheet.estaAberto()) return false;
    sheet.fechar({ viaHistorico: true });
    return true;
  },
});

const navegar = (hash, opcoes) => nav.ir(hash, opcoes);
const empilhar = (hash) => nav.empilhar(hash);
const substituir = (hash) => nav.substituir(hash);
const voltarNoApp = () => nav.voltar();

// ---------------------------------------------------------------------------
// Tela: Home
// ---------------------------------------------------------------------------
function renderHomeView() {
  definirTitulo({
    titulo: 'Bíblia ARC',
    subtitulo: `${estado.livros.length || 66} livros · ${numeroBr(31102)} versículos · edição 1948 (CCB)`,
    voltar: false,
  });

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

/** Último capítulo lido (para o card "Continuar leitura"). */
function ultimaLeitura() {
  const registros = [...estado.progresso.values()].sort(
    (a, b) => (b.atualizado_em || 0) - (a.atualizado_em || 0),
  );
  if (!registros.length) {
    const pos = getLastPosition();
    if (!pos) return null;
    const livro = estado.livros.find((l) => Number(l.id) === Number(pos.livro_id));
    return livro ? { livro, nome: livro.nome, capitulo: pos.capitulo, porcentagem: 0 } : null;
  }
  const ultimo = registros[0];
  const livro = estado.livros.find((l) => Number(l.id) === Number(ultimo.livro_id));
  if (!livro) return null;
  return { livro, nome: livro.nome, capitulo: ultimo.capitulo, porcentagem: ultimo.porcentagem };
}

// ---------------------------------------------------------------------------
// Tela: Leitor (Etapa 5)
// ---------------------------------------------------------------------------
async function abrirLivro(livro, capitulo = 1) {
  estado.livro = livro;
  estado.capitulo = Math.max(1, Math.min(Number(livro.total_capitulos), Number(capitulo) || 1));
  // Primeira entrada do leitor empilha (voltar = tela anterior). Se já estamos
  // lendo (ex.: pulo por referência dentro da gaveta), substitui — nunca
  // empilha leitor sobre leitor.
  const hash = `#/livro/${livro.id}/${estado.capitulo}`;
  if (rotaAtual().nome === 'leitor') substituir(hash);
  else empilhar(hash);
  await renderLeitor();
}

async function renderLeitor() {
  const livro = estado.livro;
  if (!livro) {
    navegar('#/', { replace: true });
    return;
  }

  view.replaceChildren(el('p', { class: 'vazio' }, 'Abrindo capítulo…'));
  const dados = await carregarCapitulo(livro.id, estado.capitulo);

  if (!dados?.versiculos?.length) {
    view.replaceChildren(
      el('div', { class: 'painel' },
        el('p', { class: 'painel__titulo' }, 'Capítulo indisponível offline'),
        el('p', { class: 'painel__texto' },
          navigator.onLine
            ? 'Este capítulo não está no servidor nem no pacote estático. Confirme o schema e o seed (npm run db:seed).'
            : 'Conecte-se à internet ou baixe a Bíblia completa em Ajustes → Descarregar Aplicativo.'),
        el('button', {
          class: 'btn btn--tonal btn--full',
          type: 'button',
          onclick: () => navegar('#/ajustes'),
        }, 'Ir para Ajustes'),
      ),
    );
    return;
  }

  estado.versiculos = dados.versiculos;
  estado.origem = dados.origem || 'local';
  setLastPosition({ livro_id: livro.id, capitulo: estado.capitulo });
  atualizarChipConexao(estado.origem === 'local' ? 'offline' : estado.origem);

  definirTitulo({
    titulo: `${livro.nome} ${estado.capitulo}`,
    subtitulo: '',
    voltar: true,
    onVoltar: voltarNoApp,
  });

  // Progresso ANTES de pintar: a % do cabeçalho já sai atualizada. Grava no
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
    onCapituloConcluido: () => concluirCapitulo(),
    onMudarCapitulo: (delta) => irCapitulo(delta),
    onIrCapitulo: (numero) => irParaCapituloNumero(numero),
  });

  // Pré-carrega vizinhos do swipe.
  prefetchVizinhos(livro, estado.capitulo, 1);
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
  estado.capitulo = destino;
  substituir(`#/livro/${livro.id}/${destino}`);
  await renderLeitor();
  window.scrollTo({ top: 0 });
}

/** Abre (ou apenas destaca) um versículo vindo de busca/similaridade. */
async function irParaVersiculo(versiculo) {
  if (!versiculo?.livro_id) return;
  const livro = estado.livros.find((l) => Number(l.id) === Number(versiculo.livro_id));
  if (!livro) return;

  const mesmoLugar =
    Number(livro.id) === Number(estado.livro?.id) && Number(versiculo.capitulo) === Number(estado.capitulo);
  if (!mesmoLugar) await abrirLivro(livro, versiculo.capitulo);
  destacarVersiculo(versiculo.id);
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
  definirTitulo({
    titulo: 'Meus favoritos',
    subtitulo: `UUID anônimo ${getUserId().slice(0, 8)}…`,
    voltar: true,
    onVoltar: voltarNoApp,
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
// Tela: Ajustes (download em lotes, chaves de IA, armazenamento)
// ---------------------------------------------------------------------------
function renderAjustesView() {
  definirTitulo({
    titulo: 'Ajustes',
    subtitulo: 'Offline · IA · armazenamento',
    voltar: true,
    onVoltar: voltarNoApp,
  });

  renderAjustes(view, {
    estadoDownload: estado.download,
    onIniciarDownload: (onProgresso) => {
      const controle = iniciarDownload({
        onProgresso: (novo) => {
          estado.download = novo;
          onProgresso?.(novo);
          atualizarChipConexao('baixando');
        },
      });
      estado.controleDownload = controle;
      controle.promessa.then(async (final) => {
        estado.download = final;
        const desc = descreverEstado(final);
        toast(`${desc.titulo} · ${desc.detalhe}`, final.status === 'erro' ? 'erro' : 'ok', 4200);
        await carregarLivrosProntos();
        atualizarChipConexao();
        renderAjustesView();
      });
      return controle;
    },
    onCancelarDownload: () => {
      estado.controleDownload?.cancelar();
      toast('Download cancelado — dá para retomar de onde parou', 'info');
      renderAjustesView();
    },
    onLimparConteudo: async () => {
      await apagarConteudoLocal();
      estado.prontos = new Set();
      estado.progresso = new Map();
      estado.download = null;
      await carregarLivrosProntos();
    },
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
    onAtualizar: () => atualizarChipConexao(),
  });
}

// ---------------------------------------------------------------------------
// Render / roteamento
// ---------------------------------------------------------------------------
function render() {
  const rota = rotaAtual();

  // Rota no <main>: o CSS de telas grandes usa [data-rota] para escolher a
  // largura (leitura = coluna confortável; Home/listas = colunas largas).
  view.dataset.rota = rota.nome === 'continuar' ? 'leitor' : rota.nome;

  // Destroi listeners do componente anterior (swipe/teclado/painel/portaria).
  leitorAtual.ref?.destruir?.();
  leitorAtual.ref = null;
  painelAtual?.destruir?.();
  painelAtual = null;
  gateAtual?.destruir?.();
  gateAtual = null;

  // A barra lateral de fonte pertence à tela de leitura (spec §3).
  const rail = document.getElementById('font-rail');
  if (rail) rail.hidden = rota.nome !== 'leitor';

  // Portaria: enquanto este aparelho não estiver liberado, nada do app
  // aparece — exceto a rota #/painel, para o dono entrar e liberar aparelhos.
  if (!gateLiberado && rota.nome !== 'painel') {
    if (rail) rail.hidden = true;
    definirTitulo({ titulo: 'Acesso restrito', subtitulo: '', voltar: false });
    atualizarBotoesDeAdmin();
    gateAtual = renderGate(view, {
      estado: estadoGate,
      onLiberado: (novo) => {
        estadoGate = novo;
        gateLiberado = true;
        atualizarBotoesDeAdmin();
        mostrarApp();
        iniciarApp().catch((erro) => console.error('[app] falha ao iniciar após liberação:', erro));
      },
      onPainel: () => navegar('#/painel'),
    });
    return;
  }

  // Painel do administrador (a senha fica só neste aparelho).
  if (rota.nome === 'painel') {
    definirTitulo({ titulo: 'Painel', subtitulo: '', voltar: true, onVoltar: voltarNoApp });
    painelAtual = renderPainel(view, {
      onConfiguracoes: () => navegar('#/ajustes'),
      onSair: () => {
        atualizarBotoesDeAdmin();
        navegar('#/', { replace: true });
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
      renderLeitor();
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
async function verificarVersaoDoServidor({ recarregar = false } = {}) {
  try {
    const base = import.meta.env.BASE_URL || '/';
    const resposta = await fetch(`${base}version.json`.replace('//', '/'), { cache: 'no-store' });
    if (!resposta.ok) return;
    const { build } = await resposta.json();
    if (!seloDaBuild) {
      seloDaBuild = build;
      return;
    }
    if (recarregar && build !== seloDaBuild) window.location.reload();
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
  const texto = () =>
    `larg ${window.innerWidth}px · vis ${Math.round(window.visualViewport?.width || 0)}px`
    + ` · mq720 ${window.matchMedia?.('(min-width: 720px)').matches ? 'sim' : 'não'}`
    + ` · rota ${view.dataset.rota || '?'} · build ${seloDaBuild ?? '—'}`
    + ` · ${navigator.serviceWorker?.controller ? 'sw ativo' : 'sem sw'}`;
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
  document.addEventListener('biblia:voltar', voltarNoApp);

  // Instalação do PWA (src/utils/install.js): marca o <html> para o CSS de
  // “standalone” (<html data-instalado="true">) e re-renderiza os Ajustes
  // quando o estado muda (prompt disponível / app instalado).
  document.documentElement.dataset.instalado = estaInstalado() ? 'true' : 'false';
  aoMudarInstalacao(() => {
    document.documentElement.dataset.instalado = estaInstalado() ? 'true' : 'false';
    if (rotaAtual().nome === 'ajustes') renderAjustesView();
  });

  // Build nova publicada? Recarrega quando o app volta ao primeiro plano.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') verificarVersaoDoServidor({ recarregar: true });
  });

  document.getElementById('btn-kindle')?.addEventListener('click', () => {
    aplicarKindle(!estado.kindle);
    toast(
      estado.kindle ? 'Modo Kindle ativado (papel sépia, fonte serifada)' : 'Modo escuro restaurado',
      'info',
    );
  });

  document.getElementById('btn-settings')?.addEventListener('click', () => navegar('#/ajustes'));

  document.getElementById('btn-font-up')?.addEventListener('click', () => {
    aplicarFonte(estado.fonte + 1);
    document.getElementById('font-rail')?.setAttribute('data-ativo', 'true');
  });
  document.getElementById('btn-font-down')?.addEventListener('click', () => {
    aplicarFonte(estado.fonte - 1);
    document.getElementById('font-rail')?.setAttribute('data-ativo', 'true');
  });

  window.addEventListener('online', () => {
    atualizarChipConexao();
    sincronizarFavoritos().catch(() => null);
  });
  window.addEventListener('offline', () => atualizarChipConexao());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sincronizarFavoritos().catch(() => null);
  });

  // Atalho ★ (Favoritos) no App Bar, inserido dinamicamente.
  const acoes = document.querySelector('.app-bar__actions');
  if (acoes && !document.getElementById('btn-favoritos')) {
    const botao = el('button', {
      id: 'btn-favoritos',
      class: 'icon-btn',
      type: 'button',
      title: 'Meus favoritos',
      'aria-label': 'Meus favoritos',
      html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>',
    });
    botao.addEventListener('click', () => navegar('#/favoritos'));
    acoes.prepend(botao);
  }
}

// ---------------------------------------------------------------------------
// Portaria + painel: helpers de UI (botões da App Bar, sino e splash)
// ---------------------------------------------------------------------------
/** Esconde/mostra os botões conforme o acesso: ⚙️ e 🛡️ só para o dono. */
function atualizarBotoesDeAdmin() {
  const admin = temPainelLocal();
  const btnSettings = document.getElementById('btn-settings');
  if (btnSettings) btnSettings.hidden = !(admin && gateLiberado);
  const btnFavoritos = document.getElementById('btn-favoritos');
  if (btnFavoritos) btnFavoritos.hidden = !gateLiberado;

  const acoes = document.querySelector('.app-bar__actions');
  if (acoes) {
    let botao = document.getElementById('btn-painel');
    if (admin && !botao) {
      botao = el('button', {
        id: 'btn-painel',
        class: 'icon-btn',
        type: 'button',
        title: 'Painel do administrador',
        'aria-label': 'Painel do administrador',
        html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-3.11v8.8z"/></svg>',
      });
      botao.addEventListener('click', () => navegar('#/painel'));
      acoes.prepend(botao);
    }
    if (botao) botao.hidden = !admin;
  }

  if (!admin && sinoTimer) {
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
      const botao = document.getElementById('btn-painel');
      if (botao) botao.dataset.pendentes = String(r.pendentes);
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
  sinoTimer = setInterval(verificar, 60000);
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
// Bootstrap
// ---------------------------------------------------------------------------
async function iniciar() {
  carregarPreferencias();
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

  atualizarChipConexao();

  // --------------------------------------------------------------- portaria
  // Soft gate (services/gate.js): só aparelhos liberados entram; o dono que já
  // tem a senha do painel aprova o próprio aparelho automaticamente.
  try {
    estadoGate = await verificarAcesso();
    if (estadoGate.status === 'pendente' && temPainelLocal()) {
      const liberado = await autoAprovarSeAdmin().catch(() => false);
      if (liberado) estadoGate = { ...estadoGate, status: 'permitido' };
    }
  } catch (erro) {
    console.warn('[app] portaria indisponível:', erro);
    estadoGate = { status: 'sem-gate' };
  }
  gateLiberado = estadoGate.status === 'permitido' || estadoGate.status === 'sem-gate';

  if (!gateLiberado) {
    mostrarApp();
    atualizarBotoesDeAdmin();
    render(); // desenha a tela “Acesso restrito”
    iniciarSinoDoPainel();
    return;
  }

  await iniciarApp();
}

/** Inicialização normal (depois que a portaria libera o aparelho). */
async function iniciarApp() {
  // Troca de edição do texto (ex.: ARC 2009 → ARC 1948): o IndexedDB já migrou ao
  // abrir o banco (v1→v2); aqui limpamos também os caches do Service Worker para
  // o app não continuar servindo capítulos da edição antiga.
  if (await textoPrecisaRevalidar().catch(() => false)) {
    await falarComSw({ type: 'CLEAR_ALL' }, { timeout: 4000 }).catch(() => null);
    await marcarTextoRevalidado().catch(() => null);
    toast('Texto atualizado para a edição 1948 (CCB) — recarregando o conteúdo', 'info', 5000);
  }

  try {
    estado.livros = await listarLivros();
  } catch (erro) {
    console.warn('[app] falha ao listar livros:', erro);
    estado.livros = [];
  }

  await Promise.all([carregarProgresso(), carregarFavoritosEmMemoria(), carregarLivrosProntos()]);

  estado.download = await estadoSalvo();
  await verificarDownload().catch(() => null);

  mostrarApp();

  // Rota inicial: permite abrir direto em #/livro/43/3 (deep link do manifesto).
  render();

  if (!swPronto()) {
    console.info('[app] Service Worker ainda não controla a página (primeira visita).');
  }

  // Sincroniza favoritos pendentes quando houver rede.
  sincronizarFavoritos().catch(() => null);

  // Botões de administrador + sino de pedidos do painel.
  atualizarBotoesDeAdmin();
  iniciarSinoDoPainel();
}

iniciar().catch((erro) => {
  console.error('[app] falha na inicialização:', erro);
  const splash = document.getElementById('app-splash');
  if (splash) splash.querySelector('.splash__hint').textContent = 'Falha ao iniciar. Veja o console.';
});
