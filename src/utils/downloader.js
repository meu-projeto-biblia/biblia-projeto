/**
 * ============================================================================
 *  downloader.js — baixa a Bíblia completa para leitura offline (IndexedDB).
 *  Quem dispara é a ação Offline do Painel Edge (instalar/baixar/verificar).
 *
 *  REGRA DE OURO: baixar e inserir LIVRO POR LIVRO, em LOTES curtos, cedendo o
 *  controle ao event loop entre cada lote para não travar a Main Thread de
 *  navegador móvel. Uma barra de progresso visual é atualizada continuamente.
 * ============================================================================
 */
import { baixarLivroCompleto, listarLivros } from '../services/bibliaService.js';
import { STORES, count, getMeta, setMeta, cederControle, limparTudo } from '../services/localDb.js';
import { precachearUrls, falarComSw } from './registerSw.js';

export const CHAVE_ESTADO = 'download_estado';

/** Estima uso de disco e permissão de persistência. */
export async function medirArmazenamento() {
  const estimativa = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
  return {
    usadoMB: estimativa ? Math.round((estimativa.usage || 0) / 1048576) : null,
    cotaMB: estimativa ? Math.round((estimativa.quota || 0) / 1048576) : null,
    persistente: await globalThis.navigator?.storage?.persisted?.().catch(() => false),
  };
}

/** Pede armazenamento persistente (evita limpeza automática pelo Android). */
export async function pedirPersistencia() {
  try {
    return (await globalThis.navigator?.storage?.persist?.()) || false;
  } catch {
    return false;
  }
}

/**
 * Inicia o download completo da Bíblia (livro por livro).
 *
 * @param {{
 *   onProgresso?: Function,   // recebe o estado completo a cada lote
 *   onLivro?: Function,       // recebe { livro, status, erro? }
 *   livrosAlvo?: number[],    // ids específicos (ex.: só o NT)
 *   pularProntos?: boolean    // retoma de onde parou
 * }} opts
 * @returns {{ promessa: Promise<object>, cancelar: Function, estado: Function }}
 */
export function iniciarDownload({ onProgresso, onLivro, livrosAlvo, pularProntos = true } = {}) {
  const controlador = new AbortController();

  // Pede “armazenamento persistente” no mesmo gesto do usuário (evita que o
  // navegador apague os dados baixados quando o celular fica sem espaço).
  // Silencioso — o estado aparece na estatística do painel de Armazenamento.
  pedirPersistencia().catch(() => null);

  const estado = {
    ativo: true,
    cancelado: false,
    iniciadoEm: Date.now(),
    terminadoEm: null,
    livroAtual: null,
    totalLivros: 0,
    livrosProntos: 0,
    versiculosInseridos: 0,
    versiculosNoBanco: 0,
    progresso: 0, // 0..1
    etaSegundos: null,
    versiculosPorSegundo: 0,
    status: 'iniciando', // iniciando | baixando | concluido | cancelado | erro
    erro: null,
    detalhes: [],
  };

  const emitir = () => onProgresso?.({ ...estado });
  const marcar = (livro, status, extra = {}) => {
    const registro = { livro, status, ...extra };
    const indice = estado.detalhes.findIndex((d) => d.livro.id === livro.id);
    if (indice >= 0) estado.detalhes[indice] = { ...estado.detalhes[indice], ...registro };
    else estado.detalhes.push(registro);
    onLivro?.({ livro, status, ...extra });
  };

  const promessa = (async () => {
    try {
      const todos = await listarLivros({ forceRemote: navigator.onLine });
      const alvos = livrosAlvo?.length
        ? todos.filter((l) => livrosAlvo.includes(Number(l.id)))
        : todos;
      estado.totalLivros = alvos.length;
      estado.status = 'baixando';
      emitir();

      const totalCapitulos = alvos.reduce((soma, l) => soma + Number(l.total_capitulos || 0), 0) || 1;
      let capitulosFeitos = 0;
      const t0 = performance.now();

      // 1 livro por vez: memória previsível e UI sempre responsiva.
      for (const livro of alvos) {
        if (controlador.signal.aborted) {
          estado.status = 'cancelado';
          estado.cancelado = true;
          break;
        }

        estado.livroAtual = livro;
        marcar(livro, 'baixando');
        emitir();
        const inicioLivro = performance.now();

        try {
          const prontoAntes = pularProntos ? await getMeta(`livro_pronto_${livro.id}`, false) : false;
          if (prontoAntes) {
            marcar(livro, 'pronto', { origem: 'cache', ms: 0 });
            capitulosFeitos += Number(livro.total_capitulos || 0);
            estado.livrosProntos += 1;
            estado.progresso = capitulosFeitos / totalCapitulos;
            emitir();
            continue;
          }

          const resultado = await baixarLivroCompleto(livro, {
            sinal: controlador.signal,
            onProgresso: ({ inseridos, progresso }) => {
              estado.versiculosInseridos += inseridos;
              const dentro = Math.min(
                Number(livro.total_capitulos || 0) * (progresso || 0),
                Number(livro.capitulos || 0),
              );
              estado.progresso = Math.min(0.999, (capitulosFeitos + dentro) / totalCapitulos);

              const segundos = (performance.now() - t0) / 1000;
              const porSegundo = segundos > 0 ? estado.versiculosInseridos / segundos : 0;
              estado.versiculosPorSegundo = Math.round(porSegundo);
              // ETA aproximada: versículos restantes / velocidade média.
              const restantes = Math.max(0, totalCapitulos - capitulosFeitos - dentro) * 26;
              estado.etaSegundos = porSegundo > 0 ? Math.round(restantes / porSegundo) : null;
              emitir();
            },
          });

          if (resultado.origem === 'indisponivel') {
            marcar(livro, 'sem-dados', { erro: 'Sem dados no Supabase nem no bundle estático' });
          } else {
            await setMeta(`livro_pronto_${livro.id}`, true);
            await setMeta(`livro_origem_${livro.id}`, resultado.origem);
            marcar(livro, 'pronto', {
              versiculos: resultado.inseridos,
              origem: resultado.origem,
              ms: Math.round(performance.now() - inicioLivro),
            });
            estado.livrosProntos += 1;
          }
          capitulosFeitos += Number(livro.total_capitulos || 0);
        } catch (erro) {
          if (erro?.name === 'AbortError') {
            estado.cancelado = true;
            estado.status = 'cancelado';
            marcar(livro, 'cancelado');
            break;
          }
          // Um erro de rede em um livro não derruba o download inteiro.
          marcar(livro, 'erro', { erro: erro?.message || String(erro) });
          console.warn(`[downloader] falha no livro ${livro.nome}:`, erro);
          capitulosFeitos += Number(livro.total_capitulos || 0);
        }

        estado.progresso = Math.min(0.999, capitulosFeitos / totalCapitulos);
        emitir();
        // Respira entre livros: a UI pinta e o GC roda.
        await cederControle();
      }

      if (estado.status !== 'cancelado') {
        estado.status = 'concluido';
        estado.progresso = 1;
        await setMeta('ultimo_download', Date.now());
      }
      estado.ativo = false;
      estado.terminadoEm = Date.now();
      estado.versiculosNoBanco = await count(STORES.versiculos);

      // SW: guarda os JSONs de fallback dos livros baixados (offline total).
      if (navigator.serviceWorker?.controller) {
        precachearUrls(
          estado.detalhes.filter((d) => d.status === 'pronto').map((d) => `/data/livros/${d.livro.slug}.json`),
        ).catch(() => null);
      }

      await setMeta(CHAVE_ESTADO, { ...estado });
      emitir();
      return { ...estado };
    } catch (erro) {
      estado.ativo = false;
      estado.status = 'erro';
      estado.erro = erro?.message || String(erro);
      emitir();
      return { ...estado };
    }
  })();

  return {
    promessa,
    cancelar: () => {
      controlador.abort();
      estado.status = 'cancelado';
      estado.cancelado = true;
      estado.ativo = false;
      emitir();
    },
    estado: () => ({ ...estado }),
  };
}

/** Estado salvo do último download (para restaurar a UI ao abrir o app). */
export async function estadoSalvo() {
  return getMeta(CHAVE_ESTADO, null);
}

/** Verifica se a Bíblia está completa no aparelho. */
export async function verificarDownload({ totalEsperado = 31102 } = {}) {
  const livros = await count(STORES.livros);
  const versiculos = await count(STORES.versiculos);
  const porcentagem = Math.min(100, Math.round((versiculos / totalEsperado) * 100));
  return {
    livros,
    versiculos,
    totalEsperado,
    porcentagem,
    completo: porcentagem >= 98,
    atualizadoEm: await getMeta('ultimo_download', null),
  };
}

/** Apaga todo o conteúdo local (usado pelos Ajustes). */
export async function apagarConteudoLocal() {
  await limparTudo();
  await falarComSw({ type: 'CLEAR_ALL' }, { timeout: 3000 });
  return true;
}

/**
 * Formata o estado do download em texto legível para a UI.
 * @returns {{ titulo: string, detalhe: string, porcentagem: number }}
 */
export function descreverEstado(estado) {
  if (!estado) {
    return { titulo: 'Não iniciado', detalhe: '', porcentagem: 0 };
  }
  const porcentagem = Math.round((estado.progresso || 0) * 100);
  const eta = estado.etaSegundos
    ? ` · ~${Math.max(1, Math.round(estado.etaSegundos / 60))} min restantes`
    : '';
  const mapa = {
    iniciando: ['Preparando…', 'Lendo a lista dos 66 livros'],
    baixando: [
      `Baixando ${estado.livroAtual?.nome || ''}…`.trim(),
      `${estado.livrosProntos}/${estado.totalLivros} livros · ${Number(
        estado.versiculosInseridos || 0,
      ).toLocaleString('pt-BR')} versículos${eta}`,
    ],
    concluido: [
      'Bíblia disponível offline',
      `${Number(estado.versiculosNoBanco || estado.versiculosInseridos || 0).toLocaleString(
        'pt-BR',
      )} versículos gravados no IndexedDB`,
    ],
    cancelado: ['Download cancelado', 'Você pode retomar de onde parou'],
    erro: ['Falha no download', estado.erro || 'Tente novamente'],
  };
  const [titulo, detalhe] = mapa[estado.status] || ['Aguardando', ''];
  return { titulo, detalhe, porcentagem };
}
