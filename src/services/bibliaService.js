/**
 * ============================================================================
 *  bibliaService.js — acesso ao conteúdo (offline-first em 3 camadas)
 *
 *    1. IndexedDB  (instantâneo, offline)
 *    2. Supabase   (REST, quando online) → grava no IndexedDB
 *    3. /data/**   (JSON estático da build) → grava no IndexedDB
 *
 *  Todas as funções devolvem dados no mesmo formato, venha de onde vierem.
 * ============================================================================
 */
import { supabaseConfigurado, query } from './supabaseClient.js';
import {
  STORES,
  get,
  put,
  del,
  getAll,
  putEmLotes,
  listarLivros as listarLivrosLocal,
  salvarLivros,
  prepararVersiculo,
  getCapitulo,
  listarVersiculosDoLivro,
  getMeta,
  setMeta,
  salvarFavoritoLocal,
  removerFavoritoLocal,
  listarFavoritos,
  favoritosPendentes,
  salvarPalavraLocal,
  palavrasPendentes,
  palavrasRemovidasPendentes,
  listarPalavras,
  getProgresso,
  salvarProgresso,
  listarProgresso,
} from './localDb.js';
import { getUserId } from '../utils/device.js';

/** URL base dos dados estáticos empacotados na build. */
const baseDados = () => `${import.meta.env.BASE_URL || '/'}data`.replace('//', '/');

/** 66 livros vêm do bundle quando o IndexedDB está vazio e não há rede. */
export async function metadadosEmbutidos() {
  if (!metadadosEmbutidos._cache) {
    const res = await fetch(`${baseDados()}/livros.json`, { cache: 'force-cache' });
    if (!res.ok) throw new Error('livros.json ausente na build');
    metadadosEmbutidos._cache = await res.json();
  }
  return metadadosEmbutidos._cache;
}

/**
 * Lista os 66 livros: IndexedDB → Supabase → bundle.
 * @returns {Promise<Array<object>>}
 */
export async function listarLivros({ forceRemote = false } = {}) {
  if (!forceRemote) {
    const locais = await listarLivrosLocal();
    if (locais.length >= 66) return locais;
  }

  if (supabaseConfigurado && navigator.onLine) {
    const { data, error } = await query(
      (sb) =>
        sb.from('livros').select('id,slug,nome,abreviacao,testamento,total_capitulos,ordem').order('ordem'),
      { contexto: 'livros' },
    );
    // Só aceita o remoto se vier o catálogo completo (senão usa o bundle local).
    if (data?.length >= 66) {
      await salvarLivros(data);
      await setMeta('livros_versao', Date.now());
      return data;
    }
    if (error) console.warn('[biblia] Supabase indisponível, usando bundle:', error.message);
    else if (data?.length) {
      console.warn(`[biblia] Supabase tem ${data.length} livros (esperado 66) — usando o bundle.`);
    }
  }

  const embutidos = await metadadosEmbutidos();
  await salvarLivros(embutidos);
  return embutidos;
}

/** Busca um capítulo no Supabase e persiste em lotes no IndexedDB. */
async function baixarCapituloRemoto(livroId, capitulo) {
  const { data, error } = await query((sb) =>
    sb
      .from('versiculos')
      .select('id,livro_id,capitulo,versiculo,texto,titulo_subtitulo,paragrafo')
      .eq('livro_id', livroId)
      .eq('capitulo', capitulo)
      .order('versiculo'),
  );
  if (error || !data?.length) return null;
  await putEmLotes(STORES.versiculos, data.map(prepararVersiculo), { tamanhoLote: 200 });
  return (await getCapitulo(livroId, capitulo)) || null;
}

/** Busca um capítulo no JSON estático empacotado (/data/livros/<slug>.json). */
async function baixarCapituloEstatico(livroId, capitulo) {
  const livros = await metadadosEmbutidos();
  const livro = livros.find((l) => Number(l.id) === Number(livroId));
  if (!livro) return null;
  try {
    const res = await fetch(`${baseDados()}/livros/${livro.slug}.json`, { cache: 'force-cache' });
    if (!res.ok) return null;
    const json = await res.json();
    const lista = json.capitulos?.[String(capitulo)] || json.capitulos?.[capitulo] || [];
    const versiculos = lista.map((v, i) =>
      prepararVersiculo({
        id: v.id ?? Number(livroId) * 1000000 + Number(capitulo) * 1000 + (v.numero ?? i + 1),
        livro_id: Number(livroId),
        capitulo: Number(capitulo),
        numero: v.numero ?? i + 1,
        texto: v.texto,
        titulo_subtitulo: v.titulo_subtitulo ?? null,
        paragrafo: v.paragrafo ?? false,
      }),
    );
    if (!versiculos.length) return null;
    await putEmLotes(STORES.versiculos, versiculos, { tamanhoLote: 200 });
    await put(STORES.capitulos, {
      chave: `${livroId}:${capitulo}`,
      livro_id: Number(livroId),
      capitulo: Number(capitulo),
      versiculos,
    });
    return { livro_id: Number(livroId), capitulo: Number(capitulo), versiculos, origem: 'estatico' };
  } catch {
    return null;
  }
}

/**
 * Carrega um capítulo (IndexedDB → Supabase → estático).
 * @returns {Promise<{livro_id:number, capitulo:number, versiculos:Array, origem:string}|null>}
 */
export async function carregarCapitulo(livroId, capitulo) {
  const local = await getCapitulo(livroId, capitulo);
  if (local?.versiculos?.length) return { ...local, origem: 'local' };

  if (navigator.onLine) {
    const remoto = await baixarCapituloRemoto(livroId, capitulo);
    if (remoto) return { ...remoto, origem: 'supabase' };
  }
  const estatico = await baixarCapituloEstatico(livroId, capitulo);
  if (estatico) return estatico;
  return null;
}

/** Pré-carrega capítulos vizinhos para o swipe ser instantâneo. */
export function prefetchVizinhos(livro, capitulo, janela = 1) {
  const alvos = [];
  for (let d = 1; d <= janela; d += 1) {
    if (capitulo - d >= 1) alvos.push(capitulo - d);
    if (capitulo + d <= Number(livro.total_capitulos)) alvos.push(capitulo + d);
  }
  alvos.forEach((cap) => {
    carregarCapitulo(livro.id, cap).catch(() => null); // background, sem bloquear
  });
}

/**
 * Títulos de perícope de TODOS os capítulos de um livro, em ordem — alimenta o
 * sumário do leitor (lista de capítulos do cabeçalho).
 *
 * Fontes, na ordem:
 *   1. JSON estático do livro (1 request; o Service Worker guarda o JSON dos
 *      livros baixados, então funciona offline quando o livro está completo);
 *   2. IndexedDB (versículos já no aparelho — cobre capítulos lidos/baixados).
 *
 * Degrada em silêncio: o que não existir vira capítulo sem título (a lista
 * ainda mostra o número). É só leitura — não grava nada.
 *
 * @param {object} livro item de `livros` (precisa de id, slug, total_capitulos)
 * @returns {Promise<Array<{capitulo:number, titulos:Array<{numero:number, texto:string}>}>>}
 */
export async function listarTitulosDosCapitulos(livro) {
  const total = Math.max(0, Number(livro?.total_capitulos) || 0);
  const porCapitulo = new Map(); // capitulo → [{ numero, texto }]

  const anotar = (capitulo, lista) => {
    porCapitulo.set(
      Number(capitulo),
      (lista || [])
        .filter((v) => v.titulo_subtitulo)
        .map((v) => ({ numero: Number(v.numero ?? v.versiculo), texto: String(v.titulo_subtitulo) }))
        .sort((a, b) => a.numero - b.numero),
    );
  };

  // 1) JSON estático do livro — o capítulo que veio, veio por inteiro.
  if (livro?.slug) {
    try {
      const res = await fetch(`${baseDados()}/livros/${livro.slug}.json`, { cache: 'force-cache' });
      if (res.ok) {
        const json = await res.json();
        for (const [capitulo, lista] of Object.entries(json.capitulos || {})) {
          if (!porCapitulo.has(Number(capitulo))) anotar(capitulo, lista);
        }
      }
    } catch {
      /* offline sem cache: cai no IndexedDB */
    }
  }

  // 2) IndexedDB — completa os capítulos que o JSON não cobriu.
  if (porCapitulo.size < total) {
    try {
      const locais = await listarVersiculosDoLivro(livro.id);
      const porCapituloLocal = new Map();
      locais.forEach((v) => {
        if (!v.titulo_subtitulo || porCapitulo.has(Number(v.capitulo))) return;
        if (!porCapituloLocal.has(Number(v.capitulo))) porCapituloLocal.set(Number(v.capitulo), []);
        porCapituloLocal.get(Number(v.capitulo)).push(v);
      });
      porCapituloLocal.forEach((lista, capitulo) => anotar(capitulo, lista));
    } catch {
      /* sem IndexedDB: segue com o que o JSON trouxe */
    }
  }

  const sumario = [];
  for (let capitulo = 1; capitulo <= total; capitulo += 1) {
    sumario.push({ capitulo, titulos: porCapitulo.get(capitulo) || [] });
  }
  return sumario;
}

// ---------------------------------------------------------------------------
// Downloader — baixa UM LIVRO por vez, gravando em lotes (Etapa 3.3)
// ---------------------------------------------------------------------------
/**
 * Baixa (ou importa do bundle) um livro inteiro e grava no IndexedDB.
 *
 * @param {object} livro item de `livros`
 * @param {{ onProgresso?: Function, sinal?: AbortSignal }} opts
 *   onProgresso({ inseridos, inseridosLivro, progresso }) → barra visual
 * @returns {Promise<{inseridos:number, origem:string, capitulos:number}>}
 */
export async function baixarLivroCompleto(livro, { onProgresso, sinal } = {}) {
  const totalCapitulos = Number(livro.total_capitulos || 0);
  let inseridosLivro = 0;

  // 1) Supabase: páginas de 1000 versículos (≈1 request por capítulo grande).
  if (supabaseConfigurado && navigator.onLine) {
    const tamanho = 1000;
    let pagina = 0;
    let algum = false;
    let terminou = false;
    let ultimoCapitulo = 1;

    while (!terminou && pagina <= 40) {
      if (sinal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      const { data, error } = await query((sb) =>
        sb
          .from('versiculos')
          .select('id,livro_id,capitulo,versiculo,texto,titulo_subtitulo,paragrafo')
          .eq('livro_id', livro.id)
          .order('capitulo', { ascending: true })
          .order('versiculo', { ascending: true })
          .range(pagina * tamanho, pagina * tamanho + tamanho - 1),
      );
      if (error || !data?.length) break;

      algum = true;
      const preparados = data.map(prepararVersiculo);
      // Agrupa o lote por capítulo para manter o cache de render coerente.
      const porCapitulo = new Map();
      preparados.forEach((v) => {
        if (!porCapitulo.has(v.capitulo)) porCapitulo.set(v.capitulo, []);
        porCapitulo.get(v.capitulo).push(v);
      });

      await putEmLotes(STORES.versiculos, preparados, {
        tamanhoLote: 400,
        sinal,
        onLote: ({ inseridos: n }) => {
          inseridosLivro += n;
        },
      });

      for (const [cap, versiculos] of porCapitulo) {
        ultimoCapitulo = Math.max(ultimoCapitulo, cap);
        await del(STORES.capitulos, `${livro.id}:${cap}`); // invalida cache do capítulo
      }

      const progresso = totalCapitulos ? Math.min(0.99, ultimoCapitulo / totalCapitulos) : 0.5;
      onProgresso?.({ livro, inseridos: preparados.length, inseridosLivro, progresso });

      terminou = data.length < tamanho;
      pagina += 1;
    }

    if (algum) return { inseridos: inseridosLivro, origem: 'supabase', capitulos: totalCapitulos };
  }

  // 2) Fallback: JSON estático do livro (1 request) gravado em lotes.
  const res = await fetch(`${baseDados()}/livros/${livro.slug}.json`, { cache: 'force-cache' }).catch(
    () => null,
  );
  if (!res || !res.ok) return { inseridos: 0, origem: 'indisponivel', capitulos: totalCapitulos };

  const json = await res.json();
  const capitulos = Object.entries(json.capitulos || {}).sort((a, b) => Number(a[0]) - Number(b[0]));

  for (const [cap, lista] of capitulos) {
    if (sinal?.aborted) throw new DOMException('Cancelado', 'AbortError');
    const preparados = lista.map((v, i) =>
      prepararVersiculo({
        id: v.id ?? Number(livro.id) * 1000000 + Number(cap) * 1000 + (v.numero ?? i + 1),
        livro_id: Number(livro.id),
        capitulo: Number(cap),
        numero: v.numero ?? i + 1,
        texto: v.texto,
        titulo_subtitulo: v.titulo_subtitulo ?? null,
        paragrafo: v.paragrafo ?? false,
      }),
    );
    await putEmLotes(STORES.versiculos, preparados, { tamanhoLote: 400, sinal });
    await put(STORES.capitulos, {
      chave: `${livro.id}:${cap}`,
      livro_id: Number(livro.id),
      capitulo: Number(cap),
      versiculos: preparados,
    });
    inseridosLivro += preparados.length;
    onProgresso?.({
      livro,
      inseridos: preparados.length,
      inseridosLivro,
      progresso: Number(cap) / Math.max(1, totalCapitulos),
    });
  }
  return { inseridos: inseridosLivro, origem: 'estatico', capitulos: totalCapitulos };
}

// ---------------------------------------------------------------------------
// Favoritos — grava local (funciona offline) e sincroniza com o Supabase
// ---------------------------------------------------------------------------
/** Liga/desliga favorito. Retorna { favorito: boolean }. */
export async function alternarFavorito(versiculo, referencia, extra = {}) {
  const userId = getUserId();
  const chave = `${userId}:${versiculo.id}`;
  const existente = await get(STORES.favoritos, chave);

  if (existente) {
    await removerFavoritoLocal(userId, versiculo.id);
    if (supabaseConfigurado && navigator.onLine) {
      await query((sb) =>
        sb.from('favoritos').delete().eq('user_id', userId).eq('versiculo_id', versiculo.id),
      );
    }
    return { favorito: false };
  }

  const registro = {
    chave,
    user_id: userId,
    versiculo_id: versiculo.id,
    livro_id: versiculo.livro_id,
    capitulo: versiculo.capitulo,
    numero: versiculo.numero,
    referencia,
    texto: versiculo.texto,
    nota: extra.nota ?? null,
    cor: extra.cor ?? 'amarelo',
    tags: extra.tags ?? [],
  };
  await salvarFavoritoLocal(registro);

  if (supabaseConfigurado && navigator.onLine) {
    const { error } = await query((sb) =>
      sb.from('favoritos').upsert(
        {
          user_id: userId,
          versiculo_id: versiculo.id,
          nota: registro.nota,
          cor: registro.cor,
          tags: registro.tags,
        },
        { onConflict: 'user_id,versiculo_id' },
      ),
    );
    if (!error) await put(STORES.favoritos, { ...registro, pendente: false });
  }
  return { favorito: true, registro };
}

/**
 * Aplica/atualiza a COR de marcação de um versículo (favorito com cor).
 * Diferente de `alternarFavorito`, NÃO alterna: sempre grava a cor pedida —
 * é o que a linha “Cor” da gaveta usa.
 */
export async function definirCorDoVersiculo(versiculo, referencia, cor) {
  const userId = getUserId();
  const chave = `${userId}:${versiculo.id}`;
  const existente = await get(STORES.favoritos, chave);

  const registro = {
    chave,
    user_id: userId,
    versiculo_id: versiculo.id,
    livro_id: versiculo.livro_id,
    capitulo: versiculo.capitulo,
    numero: versiculo.numero,
    referencia,
    texto: versiculo.texto,
    nota: existente?.nota ?? null,
    cor,
    tags: existente?.tags ?? [],
  };
  await salvarFavoritoLocal(registro);

  if (supabaseConfigurado && navigator.onLine) {
    const { error } = await query((sb) =>
      sb.from('favoritos').upsert(
        {
          user_id: userId,
          versiculo_id: versiculo.id,
          nota: registro.nota,
          cor: registro.cor,
          tags: registro.tags,
        },
        { onConflict: 'user_id,versiculo_id' },
      ),
    );
    if (!error) await put(STORES.favoritos, { ...registro, pendente: false });
  }
  return { favorito: true, registro };
}

/** Reenvia favoritos pendentes e puxa os do servidor para o IndexedDB. */
export async function sincronizarFavoritos() {
  if (!supabaseConfigurado || !navigator.onLine) return { enviados: 0, recebidos: 0 };
  const userId = getUserId();
  const pendentes = await favoritosPendentes();
  let enviados = 0;

  if (pendentes.length) {
    const payload = pendentes.map((f) => ({
      user_id: f.user_id,
      versiculo_id: f.versiculo_id,
      nota: f.nota ?? null,
      cor: f.cor ?? 'amarelo',
      tags: f.tags ?? [],
    }));
    const { error } = await query((sb) =>
      sb.from('favoritos').upsert(payload, { onConflict: 'user_id,versiculo_id' }),
    );
    if (!error) {
      enviados = payload.length;
      await putEmLotes(
        STORES.favoritos,
        pendentes.map((f) => ({ ...f, pendente: false })),
        { tamanhoLote: 100 },
      );
    }
  }

  const { data } = await query((sb) =>
    sb
      .from('favoritos')
      .select(
        'versiculo_id,nota,cor,tags,criado_em,versiculos(livro_id,capitulo,versiculo,texto,livros(nome,abreviacao))',
      )
      .eq('user_id', userId),
  );
  if (data?.length) {
    const locais = data.map((f) => ({
      chave: `${userId}:${f.versiculo_id}`,
      user_id: userId,
      versiculo_id: f.versiculo_id,
      livro_id: f.versiculos?.livro_id,
      capitulo: f.versiculos?.capitulo,
      numero: f.versiculos?.versiculo, // cache local usa `numero`
      texto: f.versiculos?.texto,
      referencia: `${f.versiculos?.livros?.nome || ''} ${f.versiculos?.capitulo || ''}:${
        f.versiculos?.versiculo || ''
      }`.trim(),
      nota: f.nota,
      cor: f.cor,
      tags: f.tags,
      criado_em: f.criado_em ? Date.parse(f.criado_em) : Date.now(),
      pendente: false,
    }));
    // O perfil pode ter trocado enquanto a rede respondia (código novo). Nunca
    // grave dados do perfil antigo por cima do que acabou de ser limpo.
    if (getUserId() !== userId) return { enviados, recebidos: 0, trocou: true };
    await putEmLotes(STORES.favoritos, locais, { tamanhoLote: 100 });
  }
  return { enviados, recebidos: data?.length || 0 };
}

export { listarFavoritos };

// ---------------------------------------------------------------------------
// Palavras — linha do tempo: o versículo salvo com a data (local + Supabase)
// ---------------------------------------------------------------------------
/** Data local no formato AAAA-MM-DD (o “dia” da linha do tempo). */
function diaLocal(ts = Date.now()) {
  const d = new Date(ts);
  const dois = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`;
}

/** Chave local da Palavra no dia. Versículos mantêm o formato antigo
 *  (`user:versiculo:dia`); títulos usam prefixo próprio para poderem coexistir
 *  com a Palavra do versículo de onde o título veio. */
function chaveDaPalavra(userId, versiculoId, dia, tipo = 'versiculo') {
  return tipo === 'titulo'
    ? `${userId}:titulo:${versiculoId}:${dia}`
    : `${userId}:${versiculoId}:${dia}`;
}

/** A Palavra de HOJE deste versículo/título (registro local) — ou null. */
export async function palavraDeHoje(versiculoId, tipo = 'versiculo') {
  const chave = chaveDaPalavra(getUserId(), versiculoId, diaLocal(), tipo);
  const registro = await get(STORES.palavras, chave);
  return registro && !registro.removida ? registro : null;
}

/**
 * Alterna a Palavra (do versículo OU do título de perícope) HOJE: salva
 * (data + texto) ou REMOVE — clicar de novo desfaz.
 *
 * Regra: UMA Palavra por versículo/título POR DIA — remover e clicar de novo no
 * mesmo dia volta a salvar; ler noutro dia cria um novo item, de propósito (é a
 * linha do tempo de quando a pessoa leu aquela parte).
 *
 * @returns {Promise<{salva:boolean, registro:object}>}
 */
async function alternarPalavraPorTipo(versiculo, referencia, tipo, texto) {
  const userId = getUserId();
  const dia = diaLocal();
  const chave = chaveDaPalavra(userId, versiculo.id, dia, tipo);
  const existente = await get(STORES.palavras, chave);

  // ---- Clique de novo = REMOVER ----
  if (existente && !existente.removida) {
    // Tombstone: some das listas na hora; com rede apaga de vez no aparelho e no
    // servidor — sem rede, o `sincronizarPalavras()` termina o recado depois
    // (sem isto a linha removida “ressuscitaria” na próxima sincronia).
    await put(STORES.palavras, { ...existente, removida: true, pendente: true });
    if (supabaseConfigurado && navigator.onLine) {
      const { error } = await query((sb) =>
        sb
          .from('palavras')
          .delete()
          .eq('user_id', userId)
          .eq('versiculo_id', versiculo.id)
          .eq('tipo', tipo)
          .eq('dia', dia),
      );
      if (!error) await del(STORES.palavras, chave);
    }
    return { salva: false, registro: existente };
  }

  // ---- Clique normal = SALVAR (cobre também re-salvar após remover) ----
  const registro = {
    chave,
    user_id: userId,
    versiculo_id: versiculo.id,
    tipo,
    livro_id: versiculo.livro_id,
    capitulo: versiculo.capitulo,
    numero: versiculo.numero,
    referencia,
    texto,
    dia,
    criado_em: Date.now(),
  };
  await salvarPalavraLocal(registro);

  if (supabaseConfigurado && navigator.onLine) {
    const { error } = await query((sb) =>
      sb.from('palavras').upsert(
        {
          user_id: userId,
          versiculo_id: versiculo.id,
          tipo,
          referencia,
          texto,
          dia,
          criado_em: new Date(registro.criado_em).toISOString(),
        },
        { onConflict: 'user_id,versiculo_id,tipo,dia' },
      ),
    );
    if (!error) await put(STORES.palavras, { ...registro, pendente: false });
  }
  return { salva: true, registro };
}

/** Alterna a Palavra do VERSÍCULO (texto do versículo). */
export async function alternarPalavra(versiculo, referencia) {
  return alternarPalavraPorTipo(versiculo, referencia, 'versiculo', versiculo.texto);
}

/** Alterna a Palavra do TÍTULO de perícope — ancorado no versículo onde ele
 *  começa (para “Minhas Palavras” abrir a leitura no lugar certo). */
export async function alternarPalavraTitulo(versiculo, referencia) {
  return alternarPalavraPorTipo(versiculo, referencia, 'titulo', versiculo.titulo_subtitulo || '');
}

/** Reenvia Palavras pendentes e puxa as do servidor (mesmo padrão dos favoritos). */
export async function sincronizarPalavras() {
  if (!supabaseConfigurado || !navigator.onLine) return { enviados: 0, recebidos: 0 };
  const userId = getUserId();
  const pendentes = await palavrasPendentes();
  let enviados = 0;

  if (pendentes.length) {
    const payload = pendentes.map((p) => ({
      user_id: p.user_id,
      versiculo_id: p.versiculo_id,
      tipo: p.tipo || 'versiculo',
      referencia: p.referencia ?? null,
      texto: p.texto,
      dia: p.dia,
      criado_em: new Date(p.criado_em || Date.now()).toISOString(),
    }));
    const { error } = await query((sb) =>
      sb.from('palavras').upsert(payload, { onConflict: 'user_id,versiculo_id,tipo,dia' }),
    );
    if (!error) {
      enviados = payload.length;
      await putEmLotes(
        STORES.palavras,
        pendentes.map((p) => ({ ...p, pendente: false })),
        { tamanhoLote: 100 },
      );
    }
  }

  // Remoções feitas offline: apaga no servidor; dando certo, some de vez no aparelho.
  const removidas = await palavrasRemovidasPendentes();
  for (const p of removidas) {
    const { error } = await query((sb) =>
      sb
        .from('palavras')
        .delete()
        .eq('user_id', p.user_id)
        .eq('versiculo_id', p.versiculo_id)
        .eq('tipo', p.tipo || 'versiculo')
        .eq('dia', p.dia),
    );
    if (!error) await del(STORES.palavras, p.chave);
  }

  // Pull — pulando o que ainda não subiu de remoção (evita “ressurreição”).
  const bloqueadas = new Set(
    (await palavrasRemovidasPendentes()).map((p) => p.chave),
  );
  const { data } = await query((sb) =>
    sb
      .from('palavras')
      .select('versiculo_id,tipo,referencia,texto,dia,criado_em,versiculos(livro_id,capitulo,versiculo)')
      .eq('user_id', userId),
  );
  if (data?.length) {
    const locais = data
      .filter((p) => !bloqueadas.has(
        chaveDaPalavra(userId, p.versiculo_id, p.dia, p.tipo || 'versiculo'),
      ))
      .map((p) => ({
        chave: chaveDaPalavra(userId, p.versiculo_id, p.dia, p.tipo || 'versiculo'),
        user_id: userId,
        versiculo_id: p.versiculo_id,
        tipo: p.tipo || 'versiculo',
        livro_id: p.versiculos?.livro_id,
        capitulo: p.versiculos?.capitulo,
        numero: p.versiculos?.versiculo,
        referencia: p.referencia,
        texto: p.texto,
        dia: p.dia,
        criado_em: p.criado_em ? Date.parse(p.criado_em) : Date.now(),
        pendente: false,
      }));
    // Mesmo cuidado dos favoritos: o perfil ativo pode ter mudado na rede.
    if (getUserId() !== userId) return { enviados, recebidos: 0, trocou: true };
    await putEmLotes(STORES.palavras, locais, { tamanhoLote: 100 });
  }
  return { enviados, recebidos: data?.length || 0 };
}

export { listarPalavras };

// ---------------------------------------------------------------------------
// Progresso de leitura
// ---------------------------------------------------------------------------
/**
 * Registra o progresso de leitura.
 *   • `porcentagem` = capítulos CONCLUÍDOS ÷ total — conta apenas os capítulos
 *     percorridos até o FIM do texto (`concluido: true`); abrir não é ler;
 *     revisitar um capítulo já concluído não soma de novo;
 *   • `capitulos_lidos` = contagem (mesma coluna do schema) e
 *     `capitulos_concluidos` = lista local que evita contar duas vezes;
 *   • `desmarcar: true` REMOVE o capítulo da lista (o “↺ Desmarcar” do leitor:
 *     a marcação manual é reversível e a porcentagem cai na hora);
 *   • `capitulo` = posição atual (usada pelo “Continuar leitura”);
 *   • grava primeiro no IndexedDB (offline-first) e sincroniza com o Supabase
 *     em segundo plano (não atrasa a leitura).
 */
export async function registrarProgresso({
  livro_id,
  nome,
  abreviacao,
  capitulo,
  totalCapitulos,
  versiculo = 1,
  concluido = false,
  desmarcar = false,
}) {
  const total = Math.max(1, Number(totalCapitulos));
  const capituloAtual = Math.max(1, Number(capitulo) || 1);

  const anterior = await getProgresso(Number(livro_id)).catch(() => null);
  const listaAnterior = Array.isArray(anterior?.capitulos_concluidos)
    ? anterior.capitulos_concluidos.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const lidos = new Set(listaAnterior);
  const jaEstava = lidos.has(capituloAtual);
  const contagemAnterior = Math.max(Number(anterior?.capitulos_lidos) || 0, lidos.size);

  if (concluido) lidos.add(capituloAtual);
  else if (desmarcar) lidos.delete(capituloAtual);

  const listaLidos = [...lidos].sort((a, b) => a - b);

  // Atualizar só a POSIÇÃO (abrir/virar capítulo) não pode recalcular a
  // contagem a partir de uma lista incompleta — era isso que zerava o
  // progresso antigo ao abrir o capítulo 20 de Gênesis.
  let quantidade = contagemAnterior;
  if (concluido) {
    quantidade = jaEstava ? contagemAnterior : Math.max(contagemAnterior, listaLidos.length);
  } else if (desmarcar) {
    quantidade = jaEstava ? Math.max(listaLidos.length, contagemAnterior - 1) : contagemAnterior;
  }

  const porcentagemAnterior = Number(anterior?.porcentagem) || 0;
  const porcentagem = !concluido && !desmarcar && porcentagemAnterior > 0
    ? porcentagemAnterior
    : Math.round((quantidade / total) * 10000) / 100;
  // Lista incompleta = modelo antigo ou pull de servidor que só tinha o
  // número. Nesse caso o sync não pode usar a lista local para apagar a
  // lista completa que outro aparelho já tenha.
  const legado = listaLidos.length < quantidade;
  // Registro local vazio pode ser só a primeira abertura antes do sync. Não
  // envie zero por cima do progresso que o servidor já tem (foi assim que os
  // 20 capítulos de Gênesis sumiram): nesse caso sobe só a posição.
  const semProgressoLocal = listaLidos.length === 0 && quantidade === 0 && porcentagem === 0;
  const registro = {
    livro_id: Number(livro_id),
    nome,
    abreviacao,
    capitulo: capituloAtual,
    versiculo: Number(versiculo),
    totalCapitulos: total,
    capitulos_concluidos: listaLidos,
    capitulos_lidos: quantidade,
    porcentagem,
    ...(legado ? { legado: true } : {}),
  };
  // Leitura de verdade: este é o único ponto que carimba “agora”. O sync
  // preserva o carimbo remoto (ver `salvarProgresso`) para não reordenar o
  // “Continuar leitura” a cada abertura do app.
  await salvarProgresso(registro, { atualizadoEm: Date.now() });

  // Sync remoto em segundo plano: falha de rede não afeta a leitura.
  if (supabaseConfigurado && navigator.onLine) {
    const userId = getUserId();
    const dados = {
      user_id: userId,
      livro_id: registro.livro_id,
      capitulo: registro.capitulo,
      versiculo: registro.versiculo,
    };
    // Com lista incompleta ou registro local ainda vazio, envia só a posição:
    // omitir as colunas de progresso preserva a lista/contagem que o servidor
    // (ou outro aparelho) já tem.
    if (!legado && !semProgressoLocal) {
      dados.porcentagem = registro.porcentagem;
      dados.capitulos_lidos = registro.capitulos_lidos;
      dados.capitulos_concluidos = registro.capitulos_concluidos;
    }
    query((sb) =>
      sb.from('progresso_leitura').upsert(dados, { onConflict: 'user_id,livro_id' }),
    ).catch(() => null);
  }
  return { ...registro, jaEstava };
}

/**
 * Sincroniza o progresso do perfil com o Supabase (mão dupla).
 *
 * Por que existe: até aqui o progresso só era ENVIADO. Ao limpar os dados do
 * navegador (ou entrar com o código em outro aparelho) a Home não tinha como
 * recuperar a posição/capítulos lidos. A lista `capitulos_concluidos` também
 * passou a subir, para as marcações ✓ voltarem junto.
 *
 * Regra de conflito: o registro mais novo vence (atualizado_em). Assim uma
 * leitura feita offline não é apagada por um servidor desatualizado.
 */
let sincronizandoProgresso = null;

export function sincronizarProgresso() {
  if (sincronizandoProgresso) return sincronizandoProgresso;
  sincronizandoProgresso = (async () => {
    if (!supabaseConfigurado || !navigator.onLine) {
      return { enviados: 0, recebidos: 0, offline: true };
    }
    const userId = getUserId();
    const locais = await listarProgresso();
    const localPorLivro = new Map(locais.map((r) => [Number(r.livro_id), r]));

    const { data, error } = await query((sb) =>
      sb
        .from('progresso_leitura')
        .select('livro_id,capitulo,versiculo,porcentagem,capitulos_lidos,capitulos_concluidos,atualizado_em')
        .eq('user_id', userId),
    );
    if (error) return { enviados: 0, recebidos: 0, erro: error.message };

    const remotas = new Map((data || []).map((r) => [Number(r.livro_id), r]));
    const quando = (valor) => {
      // Local grava número (Date.now); o Supabase devolve ISO. Antes,
      // `Date.parse(número)` virava NaN e o carimbo local era lido como 0.
      if (typeof valor === 'number' && Number.isFinite(valor)) return valor;
      const ms = Date.parse(valor);
      return Number.isFinite(ms) ? ms : 0;
    };
    const listaDeCapitulos = (r) => (Array.isArray(r?.capitulos_concluidos)
      ? [...new Set(r.capitulos_concluidos.map(Number).filter((n) => Number.isFinite(n) && n > 0))]
        .sort((a, b) => a - b)
      : []);
    const quantidadeDe = (r, lista = listaDeCapitulos(r)) =>
      Math.max(Number(r?.capitulos_lidos) || 0, lista.length);

    // 1) Sobe o que é mais novo AQUI (ex.: capítulo lido offline). Registro de
    // modelo antigo (lista incompleta) só sobe quando o servidor está zerado:
    // ele não sabe quais capítulos foram lidos e não pode apagar a lista que
    // outro aparelho já sincronizou.
    const paraEnviar = locais.filter((local) => {
      const listaLocal = listaDeCapitulos(local);
      const quantidadeLocal = quantidadeDe(local, listaLocal);
      const remota = remotas.get(Number(local.livro_id));
      if (!remota) return true;
      const listaRemota = listaDeCapitulos(remota);
      const quantidadeRemota = quantidadeDe(remota, listaRemota);
      // Local vazio + servidor com progresso = abertura antes do pull. Nunca
      // suba o zero: o servidor é a fonte até o pull restaurar o aparelho.
      if (quantidadeLocal === 0 && quantidadeRemota > 0) return false;
      if (local.legado) {
        if (quantidadeRemota > 0) return false;
        if (quantidadeLocal > 0) return true;
        return Number(local.atualizado_em || 0) > quando(remota.atualizado_em);
      }
      // Servidor zerado não apaga o progresso que existe neste aparelho.
      if (quantidadeRemota === 0 && quantidadeLocal > 0) return true;
      return Number(local.atualizado_em || 0) > quando(remota.atualizado_em);
    });
    if (paraEnviar.length) {
      const payload = paraEnviar.map((r) => ({
        user_id: userId,
        livro_id: Number(r.livro_id),
        capitulo: Math.max(1, Number(r.capitulo) || 1),
        versiculo: Math.max(1, Number(r.versiculo) || 1),
        porcentagem: Number(r.porcentagem) || 0,
        capitulos_lidos: Math.max(
          0,
          Number(r.capitulos_lidos) || (Array.isArray(r.capitulos_concluidos) ? r.capitulos_concluidos.length : 0),
        ),
        capitulos_concluidos: Array.isArray(r.capitulos_concluidos) ? r.capitulos_concluidos : [],
      }));
      const { error: erroEnvio } = await query((sb) =>
        sb.from('progresso_leitura').upsert(payload, { onConflict: 'user_id,livro_id' }),
      );
      if (erroEnvio) return { enviados: 0, recebidos: 0, erro: erroEnvio.message };
    }

    // 2) Baixa o que é mais novo NO SERVIDOR (ex.: aparelho novo).
    const livros = await listarLivrosLocal().catch(() => []);
    const livroPorId = new Map((livros || []).map((l) => [Number(l.id), l]));
    let recebidos = 0;
    for (const [livroId, remota] of remotas) {
      const local = localPorLivro.get(livroId);
      const listaLocal = listaDeCapitulos(local);
      const listaRemota = listaDeCapitulos(remota);
      const quantidadeLocal = local ? quantidadeDe(local, listaLocal) : 0;
      const quantidadeRemota = quantidadeDe(remota, listaRemota);

      // O servidor não pode apagar um progresso local só porque ainda não tem
      // a lista/contagem (ex.: registro antigo, coluna recém-criada).
      if (local) {
        if (quantidadeRemota === 0 && quantidadeLocal > 0) continue;
        if (listaRemota.length === 0 && listaLocal.length > 0) continue;
        // Local vazio precisa aceitar o progresso do servidor mesmo que o
        // carimbo local seja mais novo (abertura antes do sync).
        const servidorTemProgresso = quantidadeLocal === 0 && quantidadeRemota > 0;
        if (!servidorTemProgresso && !local.legado
          && Number(local.atualizado_em || 0) >= quando(remota.atualizado_em)) {
          continue;
        }
      }

      const livro = livroPorId.get(livroId);
      // Ao puxar a lista de um registro antigo, não perde a posição mais nova
      // deste aparelho (o “Continuar leitura” continua onde a pessoa parou).
      const localMaisNovo = Boolean(local)
        && Number(local.atualizado_em || 0) >= quando(remota.atualizado_em);
      const capitulo = Math.max(
        1,
        Number(localMaisNovo ? local.capitulo : remota.capitulo) || 1,
      );
      const versiculo = Math.max(
        1,
        Number(localMaisNovo ? local.versiculo : remota.versiculo) || 1,
      );
      const totalCapitulos = Math.max(capitulo, Number(livro?.total_capitulos) || 1);
      // Registro antigo com mais contagem que a lista remota: preserva a
      // contagem maior, mas aproveita as marcações que o servidor tiver.
      const quantidade = local?.legado
        ? Math.max(quantidadeLocal, quantidadeRemota)
        : quantidadeRemota;
      const porcentagem = Math.max(
        local?.legado ? Number(local.porcentagem) || 0 : 0,
        Number(remota.porcentagem) || 0,
        Math.round((quantidade / totalCapitulos) * 10000) / 100,
      );
      const incompleto = listaRemota.length < quantidade;

      // Se um código trocou o perfil no meio da sincronização, o que chegou é
      // do perfil antigo e não pode entrar no IndexedDB do novo.
      if (getUserId() !== userId) return { enviados: paraEnviar.length, recebidos, trocou: true };
      // Preserva o carimbo da última leitura (o maior entre o local e o
      // servidor). Gravar `Date.now()` aqui transformava o horário do sync no
      // “último lido” e fazia o cartão “Continuar leitura” saltar de livro.
      const atualizadoEm = Math.max(
        quando(local?.atualizado_em),
        quando(remota.atualizado_em),
      ) || Date.now();
      await salvarProgresso({
        livro_id: livroId,
        nome: livro?.nome || `Livro ${livroId}`,
        abreviacao: livro?.abreviacao || '',
        capitulo,
        versiculo,
        totalCapitulos,
        capitulos_concluidos: listaRemota,
        capitulos_lidos: quantidade,
        porcentagem,
        ...(incompleto ? { legado: true } : {}),
      }, { atualizadoEm, pendente: false });
      recebidos += 1;
    }

    return { enviados: paraEnviar.length, recebidos };
  })().finally(() => {
    sincronizandoProgresso = null;
  });
  return sincronizandoProgresso;
}

export { listarProgresso };

// ---------------------------------------------------------------------------
// Similaridade e Textus Receptus (ações da gaveta — Etapa 6)
// ---------------------------------------------------------------------------
/** Similaridade local (Jaccard por tokens) — usada quando não há rede/RPC. */
/** Palavras vazias: ficam de fora da comparação (todo texto tem “e”, “de”, “que”). */
const PALAVRAS_VAZIAS = new Set([
  'a', 'as', 'o', 'os', 'de', 'da', 'das', 'do', 'dos', 'e', 'em', 'no', 'na', 'nos', 'nas',
  'um', 'uma', 'uns', 'umas', 'ao', 'aos', 'pelo', 'pela', 'pelos', 'pelas', 'que', 'com',
  'por', 'para', 'se', 'lhe', 'lhes', 'ele', 'ela', 'eles', 'elas', 'dele', 'dela', 'deles',
  'delas', 'este', 'esta', 'estes', 'estas', 'esse', 'essa', 'esses', 'essas', 'isso', 'aquilo',
  'nao', 'mas', 'como', 'mais', 'muito', 'muita', 'tambem', 'pois', 'assim', 'seu', 'sua',
  'seus', 'suas', 'meu', 'minha', 'teu', 'tua', 'vos', 'vosso', 'vossa', 'nosso', 'nossa',
  'todo', 'toda', 'todos', 'todas', 'ha', 'foi', 'era', 'ser', 'sao', 'estao', 'tem', 'ter',
]);

/** Palavras de conteúdo de um texto: sem acento, sem pontuação e sem palavras vazias. */
function palavrasDeConteudo(texto) {
  const limpo = String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return (limpo.match(/[a-z0-9]+/g) || []).filter((p) => p.length > 2 && !PALAVRAS_VAZIAS.has(p));
}

/**
 * Compara o texto desta edição (ARC) com a **leitura em português do Textus
 * Receptus**: devolve a diferença em % e **quais palavras mudam** — sem isso o
 * número engana (em versículo curto, duas trocas já viram 40%). Sem texto em
 * português não há como comparar: devolve `null` (nada de inventar número
 * comparando português com grego).
 */
function comparacaoComTextus(textoArc, textus) {
  if (!textus?.traducao_literal) return null;
  const a = new Set(palavrasDeConteudo(textoArc));
  const b = new Set(palavrasDeConteudo(textus.traducao_literal));
  if (!a.size || !b.size) return null;
  let iguais = 0;
  a.forEach((p) => {
    if (b.has(p)) iguais += 1;
  });
  const uniao = a.size + b.size - iguais || 1;
  return {
    diferenca: Math.max(0, Math.min(100, Math.round((1 - iguais / uniao) * 100))),
    soNaEdicao: [...a].filter((p) => !b.has(p)),
    soNoTextus: [...b].filter((p) => !a.has(p)),
  };
}

/**
 * Semelhança entre DOIS textos (Jaccard de palavras de conteúdo) — a medida da
 * busca local de passagens semelhantes. ⚠️ Esta função foi a base da comparação
 * com o Textus até o refactor de 01/10 (`palavrasDeConteudo`); ela continua
 * sendo o coração da Similaridade local e por isso está de volta aqui.
 */
function semelhancaEntreTextos(a, b) {
  const ta = new Set(palavrasDeConteudo(a));
  const tb = new Set(palavrasDeConteudo(b));
  if (!ta.size || !tb.size) return null;
  let inter = 0;
  ta.forEach((w) => {
    if (tb.has(w)) inter += 1;
  });
  return inter / (ta.size + tb.size - inter || 1);
}

function similaridadeLocal(texto, candidatos, limite) {
  if (semelhancaEntreTextos(texto, texto) == null) return [];
  return candidatos
    .map((v) => ({ ...v, similaridade: semelhancaEntreTextos(texto, v.texto) || 0 }))
    .filter((v) => v.similaridade > 0.12)
    .sort((a, b) => b.similaridade - a.similaridade)
    .slice(0, limite);
}

/**
 * Enriquece resultados com o NOME COMPLETO do livro (`livro`) — a interface
 * nunca mostra abreviações (Gn, Sl…). Se o catálogo local faltar, devolve a
 * lista original sem quebrar.
 */
async function comNomeDoLivro(lista) {
  try {
    const livros = await getAll(STORES.livros);
    const mapa = new Map(livros.map((l) => [Number(l.id), l.nome]));
    return lista.map((r) => ({ ...r, livro: mapa.get(Number(r.livro_id)) || r.livro || '' }));
  } catch {
    return lista;
  }
}

/** Cache de sessão das passagens semelhantes — reabrir o mesmo versículo é instantâneo. */
const similaresOnline = new Map();

/**
 * Passagens semelhantes usando SÓ o aparelho (IndexedDB), sem rede.
 * Por quê existe: é instantâneo (~dezenas de ms) e a Similaridade mostra esta
 * lista primeiro; a versão online chega depois e substitui, sem segurar a tela.
 */
export async function buscarSimilaresLocal(versiculo, { limite = 10 } = {}) {
  const candidatos = (await getMeta('similaridade_cache', null)) || (await getAll(STORES.versiculos));
  const amostra = candidatos.slice(0, 4000);
  if (amostra.length && !(await getMeta('similaridade_cache', null))) {
    await setMeta('similaridade_cache', amostra);
  }
  return {
    resultados: await comNomeDoLivro(similaridadeLocal(versiculo.texto, amostra, limite)),
    origem: 'local',
  };
}

/** Versículos similares: cache da sessão → RPC no Supabase (pg_trgm) → aparelho. */
export async function buscarSimilares(versiculo, { limite = 10 } = {}) {
  const chave = `${Number(versiculo?.id) || 0}|${limite}`;
  if (similaresOnline.has(chave)) return { ...similaresOnline.get(chave), origem: 'supabase' };

  if (supabaseConfigurado && navigator.onLine) {
    const { data } = await query((sb) =>
      sb.rpc('rpc_similaridade', {
        p_texto: versiculo.texto,
        p_limite: limite,
        p_excluir: versiculo.id ?? null,
        p_fonte: 'arc',
      }),
    );
    if (data?.length) {
      const resultado = { resultados: await comNomeDoLivro(data), origem: 'supabase' };
      similaresOnline.set(chave, resultado);
      return resultado;
    }
  }
  return buscarSimilaresLocal(versiculo, { limite });
}

/**
 * Textus Receptus de um versículo (RPC → IndexedDB → null).
 * Quando recebe o `texto` da ARC, devolve também a **diferença** (0–100%) entre
 * a edição lida e a tradução literal do Textus.
 */
export async function buscarTextus({ livro_id, capitulo, numero, texto } = {}) {
  if (supabaseConfigurado && navigator.onLine) {
    const { data } = await query((sb) =>
      sb.rpc('rpc_textus', { p_livro: livro_id, p_capitulo: capitulo, p_versiculo: numero }),
    );
    if (data?.length) {
      await put(STORES.textus, { ...data[0], livro_id, capitulo, numero });
      const comparacao = comparacaoComTextus(texto, data[0]);
      return {
        textus: data[0],
        origem: 'supabase',
        diferenca: comparacao?.diferenca ?? null,
        comparacao,
      };
    }
  }
  const locais = await getAll(STORES.textus);
  const achado = locais.find(
    (t) =>
      Number(t.livro_id) === Number(livro_id) &&
      Number(t.capitulo) === Number(capitulo) &&
      Number(t.numero) === Number(numero),
  );
  const comparacao = comparacaoComTextus(texto, achado);
  return {
    textus: achado || null,
    origem: achado ? 'local' : 'vazio',
    diferenca: comparacao?.diferenca ?? null,
    comparacao,
  };
}

/** Referências cruzadas de um versículo (tabela `referencias`). */
/**
 * Preenche o versículo de destino de cada referência:
 *   1. procura no APARELHO (instantâneo e funciona offline);
 *   2. o que faltar vai numa ÚNICA consulta ao servidor (aba anônima /
 *      instalação nova, quando nada foi baixado ainda).
 * As referências ficam cacheadas já com o destino — na próxima vez vem tudo
 * completo sem consulta nenhuma.
 */
async function completarComDestinos(refs) {
  const saida = [];
  const faltando = [];
  for (const r of refs) {
    const id = Number(r.versiculo_destino_id) || null;
    // eslint-disable-next-line no-await-in-loop
    const local = id ? await get(STORES.versiculos, id).catch(() => null) : null;
    const item = { ...r, destino: local ? { ...local, id } : null };
    if (!item.destino && id) faltando.push({ id, item });
    saida.push(item);
  }

  if (faltando.length && supabaseConfigurado && navigator.onLine) {
    const ids = faltando.map((f) => f.id);
    const { data } = await query((sb) =>
      sb
        .from('versiculos')
        .select('id,livro_id,capitulo,versiculo,texto,titulo_subtitulo,paragrafo')
        .in('id', ids),
    );
    const porId = new Map((data || []).map((v) => [Number(v.id), prepararVersiculo(v)]));
    for (const f of faltando) {
      const versiculo = porId.get(f.id);
      if (versiculo) f.item.destino = { ...versiculo, id: f.id };
    }
  }
  return saida;
}

export async function buscarReferencias(versiculoId) {
  if (supabaseConfigurado && navigator.onLine) {
    const { data } = await query((sb) =>
      sb
        .from('referencias')
        .select('id,tipo,rotulo,descricao,peso,versiculo_destino_id')
        .eq('versiculo_origem_id', versiculoId)
        .order('peso', { ascending: false }),
    );
    if (data?.length) {
      // Cada referência vem com o versículo de destino: é o texto que a tela
      // mostra e o que faz o toque pular direto para lá.
      const completas = await completarComDestinos(data);
      await putEmLotes(
        STORES.referencias,
        completas.map((r) => ({ ...r, versiculo_origem_id: Number(versiculoId) })),
        { tamanhoLote: 100 },
      );
      return { referencias: completas, origem: 'supabase' };
    }
  }
  const locais = await getAll(STORES.referencias);
  return {
    referencias: locais
      .filter((r) => Number(r.versiculo_origem_id) === Number(versiculoId))
      .sort((a, b) => (b.peso || 0) - (a.peso || 0)),
    origem: 'local',
  };
}

/**
 * Referências cruzadas do CAPÍTULO inteiro — para a lista no fim do capítulo,
 * como nas Bíblias impressas. Uma consulta só para todos os versículos, e as
 * referências já vêm com o destino (para poder tocar e ir).
 */
export async function buscarReferenciasDoCapitulo(versiculos = []) {
  const ids = versiculos.map((v) => Number(v.id)).filter(Boolean);
  if (!ids.length) return [];

  let linhas = [];
  if (supabaseConfigurado && navigator.onLine) {
    const { data } = await query((sb) =>
      sb
        .from('referencias')
        .select('id,tipo,rotulo,descricao,peso,versiculo_origem_id,versiculo_destino_id')
        .in('versiculo_origem_id', ids)
        .order('peso', { ascending: false }),
    );
    linhas = data || [];
  }
  if (!linhas.length) {
    // offline: aproveita o que já foi cacheado em consultas por versículo
    const locais = await getAll(STORES.referencias);
    linhas = locais.filter((r) => ids.includes(Number(r.versiculo_origem_id)));
  }
  if (!linhas.length) return [];

  const completas = await completarComDestinos(linhas);
  const porVersiculo = new Map();
  for (const r of completas) {
    const chave = Number(r.versiculo_origem_id);
    if (!porVersiculo.has(chave)) porVersiculo.set(chave, []);
    porVersiculo.get(chave).push(r);
  }

  return versiculos
    .map((v) => ({
      versiculoId: Number(v.id),
      numero: Number(v.numero),
      referencias: porVersiculo.get(Number(v.id)) || [],
    }))
    .filter((linha) => linha.referencias.length);
}

/** Busca textual local (índice por tokens) usada na Home. */
export async function buscarNoTexto(termo, { limite = 40 } = {}) {
  const norm = String(termo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (norm.length < 3) return [];
  const todos = await getAll(STORES.versiculos);
  return todos
    .filter((v) => (v.texto_norm || '').includes(norm))
    .slice(0, limite)
    .map((v) => ({ ...v, trecho: v.texto }));
}
