/**
 * ============================================================================
 *  localDb.js — camada IndexedDB (motor offline-first, Etapa 3.2)
 *  Sem dependências externas: wrapper Promise sobre o IndexedDB nativo.
 *
 *  Object stores
 *    livros         (id)                     metadados dos 66 livros
 *    versiculos     (id) + índices           texto ARC + perícopes
 *    favoritos      (chave sintética)        favoritos locais (funciona offline)
 *    referencias    (id)
 *    textus         (id)
 *    progresso      (livro_id)
 *    meta           (chave)                  estado do download, versões
 *
 *  Regra de ouro da Etapa 3: inserir SEMPRE em lotes curtos (chunks) dentro de
 *  UMA transação por lote e devolver o controle ao event loop entre lotes,
 *  para não travar a Main Thread em celulares.
 * ============================================================================
 */

const DB_NAME = 'biblia-arc';
// v2 (2026-09-28): o texto bíblico foi trocado (ARC 2009 → ARC 1948, a edição da
// CCB). A migração limpa os stores de conteúdo para o app recarregar tudo novo.
// v3 (2026-10-18): novo store `palavras` (linha do tempo “Palavra”); o conteúdo
// baixado NÃO é limpo — só cria o store novo.
const DB_VERSION = 3;

export const STORES = {
  livros: 'livros',
  versiculos: 'versiculos',
  favoritos: 'favoritos',
  palavras: 'palavras',
  referencias: 'referencias',
  textus: 'textus',
  progresso: 'progresso',
  meta: 'meta',
  capitulos: 'capitulos', // cache do capítulo montado (JSON pronto p/ render)
};

let dbPromise = null;

/** Abre (e migra) o banco. Cacheia a promessa para reuso. */
export function abrirDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const idb = globalThis.indexedDB;
    if (!idb) {
      reject(new Error('IndexedDB indisponível neste navegador'));
      return;
    }
    const req = idb.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;
      const tx = req.transaction;
      const antigo = event.oldVersion;

      if (antigo < 1) {
        const livros = db.createObjectStore(STORES.livros, { keyPath: 'id' });
        livros.createIndex('slug', 'slug', { unique: true });
        livros.createIndex('ordem', 'ordem', { unique: false });

        const versiculos = db.createObjectStore(STORES.versiculos, { keyPath: 'id' });
        versiculos.createIndex('pos', ['livro_id', 'capitulo', 'numero'], { unique: true });
        versiculos.createIndex('livro_capitulo', ['livro_id', 'capitulo'], { unique: false });
        versiculos.createIndex('texto_busca', 'texto_norm', { unique: false });

        const favoritos = db.createObjectStore(STORES.favoritos, { keyPath: 'chave' });
        favoritos.createIndex('versiculo', 'versiculo_id', { unique: false });
        favoritos.createIndex('criado', 'criado_em', { unique: false });

        const referencias = db.createObjectStore(STORES.referencias, { keyPath: 'id', autoIncrement: true });
        referencias.createIndex('versiculo', 'versiculo_id', { unique: false });

        const textus = db.createObjectStore(STORES.textus, { keyPath: 'id', autoIncrement: true });
        textus.createIndex('pos', ['livro_id', 'capitulo', 'numero'], { unique: true });

        const progresso = db.createObjectStore(STORES.progresso, { keyPath: 'livro_id' });
        progresso.createIndex('atualizado', 'atualizado_em', { unique: false });

        db.createObjectStore(STORES.meta, { keyPath: 'chave' });
        db.createObjectStore(STORES.capitulos, { keyPath: 'chave' });
        void tx;
      }

      // ---------------------------------------------------------------------
      // v1 → v2: o texto bíblico mudou (ARC 2009 → ARC 1948, edição da CCB).
      // Limpa o conteúdo baixado e deixa um sinalizador para o app também
      // limpar os caches do Service Worker (assets + /data/livros/*.json).
      // ---------------------------------------------------------------------
      if (antigo >= 1 && antigo < 2) {
        [STORES.livros, STORES.versiculos, STORES.capitulos, STORES.textus, STORES.referencias]
          .forEach((nome) => {
            if (db.objectStoreNames.contains(nome)) tx.objectStore(nome).clear();
          });
        tx.objectStore(STORES.meta).clear();
        tx.objectStore(STORES.meta).put({
          chave: 'texto_revalidar',
          valor: true,
          atualizado_em: Date.now(),
        });
      }

      // ---------------------------------------------------------------------
      // v2 → v3: store das “Palavras” (linha do tempo do versículo salvo com a
      // data). Upgrade aditivo: nada de conteúdo é apagado.
      // ---------------------------------------------------------------------
      if (antigo < 3 && !db.objectStoreNames.contains(STORES.palavras)) {
        const palavras = db.createObjectStore(STORES.palavras, { keyPath: 'chave' });
        palavras.createIndex('criado', 'criado_em', { unique: false });
        palavras.createIndex('versiculo', 'versiculo_id', { unique: false });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('Falha ao abrir IndexedDB'));
    req.onblocked = () => reject(new Error('Banco bloqueado por outra aba. Feche as outras abas.'));
  });
  return dbPromise;
}

/** Executa `fn(stores, tx)` dentro de uma transação. */
async function comTransacao(stores, modo, fn) {
  const db = await abrirDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, modo);
    const mapa = Object.fromEntries((Array.isArray(stores) ? stores : [stores]).map((s) => [s, tx.objectStore(s)]));
    let resultado;
    try {
      resultado = fn(mapa, tx);
    } catch (err) {
      reject(err);
      return;
    }
    tx.oncomplete = () => resolve(resultado);
    tx.onabort = () => reject(tx.error || new Error('Transação abortada'));
    tx.onerror = () => reject(tx.error || new Error('Erro na transação'));
  });
}

const paraPromise = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export async function put(store, valor) {
  return comTransacao(store, 'readwrite', (s) => s[store].put(valor));
}

export async function get(store, chave) {
  const db = await abrirDb();
  return paraPromise(db.transaction(store, 'readonly').objectStore(store).get(chave));
}

export async function getAll(store, query = null, count = undefined) {
  const db = await abrirDb();
  const os = db.transaction(store, 'readonly').objectStore(store);
  return paraPromise(query ? os.getAll(query, count) : os.getAll());
}

export async function del(store, chave) {
  return comTransacao(store, 'readwrite', (s) => s[store].delete(chave));
}

export async function count(store) {
  const db = await abrirDb();
  return paraPromise(db.transaction(store, 'readonly').objectStore(store).count());
}

export async function limparStore(store) {
  return comTransacao(store, 'readwrite', (s) => s[store].clear());
}

export async function limparTudo() {
  const stores = Object.values(STORES);
  await comTransacao(stores, 'readwrite', (s) => stores.forEach((n) => s[n].clear()));
}

/**
 * Limpa só os dados PESSOAIS do perfil ativo (favoritos, Palavras e
 * progresso). Usado quando um código existente troca a identidade deste
 * aparelho: nada do perfil anterior pode se misturar com o recuperado.
 * O texto bíblico baixado NÃO é tocado.
 */
export async function limparDadosDaIdentidade() {
  const stores = [STORES.favoritos, STORES.palavras, STORES.progresso];
  await comTransacao(stores, 'readwrite', (s) => stores.forEach((n) => s[n].clear()));
}

// ---------------------------------------------------------------------------
// Escrita em LOTES (Regra de Ouro da Etapa 3: não travar a Main Thread)
// ---------------------------------------------------------------------------

/**
 * Insere/atualiza um array em lotes, cedendo o controle ao event loop entre
 * eles. `onLote({ inseridos, total })` alimenta a barra de progresso visual.
 *
 * @param {string} store
 * @param {Array<object>} itens
 * @param {{ tamanhoLote?: number, onLote?: Function, sinal?: AbortSignal }} opts
 */
export async function putEmLotes(store, itens, { tamanhoLote = 400, onLote, sinal } = {}) {
  const lista = Array.isArray(itens) ? itens : [];
  const total = lista.length;
  let inseridos = 0;

  for (let i = 0; i < total; i += tamanhoLote) {
    if (sinal?.aborted) throw new DOMException('Operação cancelada', 'AbortError');
    const lote = lista.slice(i, i + tamanhoLote);

    await comTransacao(store, 'readwrite', (s) => {
      const os = s[store];
      lote.forEach((item) => os.put(item));
    });

    inseridos += lote.length;
    if (typeof onLote === 'function') onLote({ inseridos, total, store });
    // Devolve o controle para a Main Thread (toques/frames continuam fluidos).
    await cederControle();
  }
  return { inseridos, total };
}

/** Cede o controle ao event loop: requestIdleCallback quando disponível. */
export function cederControle() {
  if (typeof globalThis.requestIdleCallback === 'function') {
    return new Promise((resolve) =>
      globalThis.requestIdleCallback(() => resolve(), { timeout: 120 }),
    );
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// ---------------------------------------------------------------------------
// Meta / estado
// ---------------------------------------------------------------------------
export async function getMeta(chave, fallback = null) {
  const item = await get(STORES.meta, chave);
  return item ? item.valor : fallback;
}

export async function setMeta(chave, valor) {
  return put(STORES.meta, { chave, valor, atualizado_em: Date.now() });
}

export async function removerMeta(chave) {
  return del(STORES.meta, chave);
}

// ---------------------------------------------------------------------------
// Livros e capítulos
// ---------------------------------------------------------------------------
export async function salvarLivros(livros) {
  return putEmLotes(STORES.livros, livros, { tamanhoLote: 66 });
}

export async function listarLivros() {
  const livros = await getAll(STORES.livros);
  return livros.sort((a, b) => a.ordem - b.ordem);
}

/** Normaliza texto para busca local (sem acentos, minúsculo). */
export function normalizar(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Prepara o versículo remoto para o formato local (com índice de busca).
 *  Fronteira de nomes: o banco usa `versiculo` (diretriz) e o cache local usa
 *  `numero` — este é o único ponto de conversão. Aceita ambos na entrada. */
export function prepararVersiculo(v) {
  return {
    id: Number(v.id),
    livro_id: Number(v.livro_id),
    capitulo: Number(v.capitulo),
    numero: Number(v.versiculo ?? v.numero),
    texto: v.texto,
    titulo_subtitulo: v.titulo_subtitulo ?? null,
    paragrafo: Boolean(v.paragrafo),
    texto_norm: normalizar(v.texto),
    pericope_norm: v.titulo_subtitulo ? normalizar(v.titulo_subtitulo) : null,
  };
}

/** Devolve o capítulo montado (usa o store `capitulos` como cache de render). */
export async function getCapitulo(livroId, capitulo) {
  const chave = `${livroId}:${capitulo}`;
  const cache = await get(STORES.capitulos, chave);
  if (cache?.versiculos?.length) return cache;

  const db = await abrirDb();
  const idx = db
    .transaction(STORES.versiculos, 'readonly')
    .objectStore(STORES.versiculos)
    .index('livro_capitulo');
  const registros = await paraPromise(
    idx.getAll(IDBKeyRange.only([Number(livroId), Number(capitulo)])),
  );
  if (!registros.length) return null;

  const versiculos = registros.sort((a, b) => a.numero - b.numero);
  const montado = { chave, livro_id: Number(livroId), capitulo: Number(capitulo), versiculos };
  await put(STORES.capitulos, montado);
  return montado;
}

export async function contarVersiculosDoLivro(livroId) {
  const db = await abrirDb();
  const idx = db
    .transaction(STORES.versiculos, 'readonly')
    .objectStore(STORES.versiculos)
    .index('livro_capitulo');
  return paraPromise(idx.count(IDBKeyRange.bound([Number(livroId), 0], [Number(livroId), 999])));
}

/** Todos os versículos do livro (índice livro_capitulo) — usado pelo sumário do
 *  leitor para montar os títulos de cada capítulo sem depender de rede. */
export async function listarVersiculosDoLivro(livroId) {
  const db = await abrirDb();
  const idx = db
    .transaction(STORES.versiculos, 'readonly')
    .objectStore(STORES.versiculos)
    .index('livro_capitulo');
  return paraPromise(idx.getAll(IDBKeyRange.bound([Number(livroId), 0], [Number(livroId), 999])));
}

/** Remove o livro do armazenamento local (economia de espaço). */
export async function apagarLivroLocal(livroId) {
  const db = await abrirDb();
  const store = db.transaction(STORES.versiculos, 'readwrite').objectStore(STORES.versiculos);
  const idx = store.index('livro_capitulo');
  return new Promise((resolve, reject) => {
    const req = idx.openKeyCursor(IDBKeyRange.bound([Number(livroId), 0], [Number(livroId), 999]));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(true);
        return;
      }
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// ---------------------------------------------------------------------------
// Favoritos (grava local primeiro; sincroniza quando houver rede)
// ---------------------------------------------------------------------------
export async function listarFavoritos() {
  const favs = await getAll(STORES.favoritos);
  return favs.sort((a, b) => (b.criado_em || 0) - (a.criado_em || 0));
}

export async function salvarFavoritoLocal(fav) {
  return put(STORES.favoritos, {
    ...fav,
    criado_em: fav.criado_em || Date.now(),
    pendente: fav.pendente ?? true,
  });
}

export async function removerFavoritoLocal(userId, versiculoId) {
  return del(STORES.favoritos, `${userId}:${versiculoId}`);
}

export async function favoritosPendentes() {
  const favs = await getAll(STORES.favoritos);
  return favs.filter((f) => f.pendente);
}

// ---------------------------------------------------------------------------
// Palavras — linha do tempo (versículo salvo com a data; local primeiro)
// Remoção: o registro não é apagado na hora quando não há rede — fica com
// `removida: true, pendente: true` (tombstone). Ele some das listas na hora e o
// `sincronizarPalavras()` apaga de vez no aparelho e no servidor quando houver
// rede (sem isto a linha apagada offline “ressuscitaria” na primeira sincronia).
// ---------------------------------------------------------------------------
export async function listarPalavras() {
  const lista = await getAll(STORES.palavras);
  return lista.filter((p) => !p.removida).sort((a, b) => (b.criado_em || 0) - (a.criado_em || 0));
}

export async function salvarPalavraLocal(palavra) {
  return put(STORES.palavras, {
    ...palavra,
    criado_em: palavra.criado_em || Date.now(),
    pendente: palavra.pendente ?? true,
  });
}

export async function palavrasPendentes() {
  const lista = await getAll(STORES.palavras);
  return lista.filter((p) => p.pendente && !p.removida);
}

export async function palavrasRemovidasPendentes() {
  const lista = await getAll(STORES.palavras);
  return lista.filter((p) => p.removida && p.pendente);
}

// ---------------------------------------------------------------------------
// Progresso de leitura
// ---------------------------------------------------------------------------
export async function getProgresso(livroId) {
  return get(STORES.progresso, Number(livroId));
}

export async function listarProgresso() {
  return getAll(STORES.progresso);
}

/**
 * Converte o carimbo de atualização para milissegundos.
 * O servidor manda ISO (`2026-10-25T...`); o aparelho grava número.
 * Se não der para interpretar, usa o horário atual.
 */
function quandoAtualizado(valor) {
  if (typeof valor === 'number' && Number.isFinite(valor)) return valor;
  const ms = Date.parse(valor);
  return Number.isFinite(ms) ? ms : Date.now();
}

/**
 * Salva o progresso de um livro.
 *
 * `atualizadoEm` NÃO é o horário em que o registro foi gravado no IndexedDB:
 * é o horário da ÚLTIMA LEITURA. Preservá-lo é o que mantém o “Continuar
 * leitura” correto depois de uma sincronização — antes, cada pull remoto
 * carimbava TODOS os livros com `Date.now()` e o cartão escolhia o último
 * registro do sync (um livro aleatório) em vez de onde a pessoa parou.
 */
export async function salvarProgresso(reg, { atualizadoEm, pendente = true } = {}) {
  return put(STORES.progresso, {
    ...reg,
    atualizado_em: quandoAtualizado(atualizadoEm ?? reg.atualizado_em),
    pendente: Boolean(pendente),
  });
}

export async function resetarProgresso() {
  return limparStore(STORES.progresso);
}

// ---------------------------------------------------------------------------
// Revalidação de texto (troca de edição da Bíblia)
// ---------------------------------------------------------------------------
/** true quando o conteúdo baixado é de uma edição antiga e deve ser recarregado. */
export async function textoPrecisaRevalidar() {
  return Boolean(await getMeta('texto_revalidar', false));
}

/** Marca a revalidação como concluída (após limpar os caches do Service Worker). */
export async function marcarTextoRevalidado() {
  return setMeta('texto_revalidar', false);
}
