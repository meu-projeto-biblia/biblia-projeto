/**
 * ============================================================================
 *  device.js — identidade anônima + preferências locais
 *  O app não possui tela de login: geramos um UUID v4 na primeira execução,
 *  guardamos no LocalStorage e usamos como `user_id` em `favoritos` e
 *  `progresso_leitura` no Supabase (Etapa 2.2).
 * ============================================================================
 */

const KEYS = {
  userId: 'biblia.user_id',
  deviceId: 'biblia.device_id',
  codigoAcesso: 'biblia.codigo_acesso',
  prefs: 'biblia.prefs',
  lastPosition: 'biblia.last_position',
  posicoesPorCapitulo: 'biblia.posicoes_por_capitulo',
  favoritos: 'biblia.favoritos_cache',
  aiKeys: 'biblia.ai.keys',
  aiLog: 'biblia.ai.log',
  download: 'biblia.download_state',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODIGO_RE = /^[A-Z0-9]{10}$/;

/** LocalStorage tolerante a falhas (modo privado, quota, SSR). */
const memory = new Map();

export function storageGet(key, fallback = null) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw != null) return raw;
  } catch {
    /* segue para memória */
  }
  return memory.has(key) ? memory.get(key) : fallback;
}

export function storageSet(key, value) {
  const raw = String(value);
  memory.set(key, raw);
  try {
    globalThis.localStorage?.setItem(key, raw);
  } catch {
    /* memória já guardou */
  }
  return raw;
}

export function storageRemove(key) {
  memory.delete(key);
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    /* ignorado */
  }
}

export function storageGetJSON(key, fallback) {
  const raw = storageGet(key, null);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function storageSetJSON(key, value) {
  return storageSet(key, JSON.stringify(value));
}

/** Gera UUID v4 sem depender de crypto.randomUUID (WebViews antigas). */
export function gerarUuid() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** UUID anônimo persistente do usuário (criado na primeira inicialização). */
export function getUserId() {
  // O código de acesso é a identidade de recuperação: se ele existe, o
  // user_id tem de ser o mesmo do código (favoritos/Palavras/progresso).
  const doCodigo = getCodigoAcesso();
  if (doCodigo) {
    storageSet(KEYS.userId, doCodigo.user_id);
    return doCodigo.user_id;
  }
  const atual = storageGet(KEYS.userId, null);
  if (atual && UUID_RE.test(atual)) return atual;
  const novo = gerarUuid();
  storageSet(KEYS.userId, novo);
  return novo;
}

/** Troca o perfil ativo (usado ao entrar com um código existente). */
export function setUserId(userId) {
  const valor = String(userId || '');
  if (!UUID_RE.test(valor)) return null;
  storageSet(KEYS.userId, valor);
  return valor;
}

// ---------------------------------------------------------------------------
// Código de acesso (credencial de recuperação do perfil)
// ---------------------------------------------------------------------------
/** Normaliza o que a pessoa digitou/colou (sem hífen, maiúsculo, 10 símbolos). */
export function normalizarCodigoAcesso(codigo) {
  return String(codigo ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
}

/** Formata para leitura: XXXXX-XXXXX (se ainda não tiver 10 símbolos, devolve o parcial). */
export function formatarCodigoAcesso(codigo) {
  const limpo = normalizarCodigoAcesso(codigo);
  return limpo.length > 5 ? `${limpo.slice(0, 5)}-${limpo.slice(5)}` : limpo;
}

/** Código salvo neste aparelho + perfil ao qual ele pertence. */
export function getCodigoAcesso() {
  const registro = storageGetJSON(KEYS.codigoAcesso, null);
  const user = String(registro?.user_id || '');
  const codigo = normalizarCodigoAcesso(registro?.codigo);
  if (!UUID_RE.test(user) || !CODIGO_RE.test(codigo)) return null;
  return {
    ...registro,
    codigo: formatarCodigoAcesso(codigo),
    user_id: user,
  };
}

/** Guarda o código e sincroniza o user_id do perfil (operação atômica local). */
export function setCodigoAcesso(registro) {
  const user = String(registro?.user_id || '');
  const codigo = normalizarCodigoAcesso(registro?.codigo);
  if (!UUID_RE.test(user) || !CODIGO_RE.test(codigo)) return null;
  const salvo = {
    ...registro,
    codigo: formatarCodigoAcesso(codigo),
    user_id: user,
  };
  storageSetJSON(KEYS.codigoAcesso, salvo);
  storageSet(KEYS.userId, user);
  return salvo;
}

export function limparCodigoAcesso() {
  storageRemove(KEYS.codigoAcesso);
}

/**
 * Antes de qualquer leitura de dados: se há código salvo, o user_id do código
 * manda. Evita abrir favoritos/progresso de um perfil diferente por engano.
 */
export function aplicarIdentidadeLocalDoCodigo() {
  const registro = getCodigoAcesso();
  if (registro) storageSet(KEYS.userId, registro.user_id);
  return registro;
}

/** Esquece onde a leitura parou (ao trocar de perfil/código). */
export function limparPosicoesDeLeitura() {
  storageRemove(KEYS.lastPosition);
  storageRemove(KEYS.posicoesPorCapitulo);
}

export function getDeviceId() {
  const atual = storageGet(KEYS.deviceId, null);
  if (atual) return atual;
  const novo = gerarUuid();
  storageSet(KEYS.deviceId, novo);
  return novo;
}

/** Adota o device devolvido pelo servidor (pedido pendente reaproveitado). */
export function setDeviceId(device) {
  const valor = String(device || '');
  if (!UUID_RE.test(valor)) return null;
  storageSet(KEYS.deviceId, valor);
  return valor;
}

export function getPrefs() {
  return storageGetJSON(KEYS.prefs, {});
}

export function setPref(chave, valor) {
  const prefs = { ...getPrefs(), [chave]: valor };
  storageSetJSON(KEYS.prefs, prefs);
  return prefs;
}

export function getLastPosition() {
  return storageGetJSON(KEYS.lastPosition, null);
}

export function setLastPosition(pos) {
  storageSetJSON(KEYS.lastPosition, { ...pos, ts: Date.now() });
}

/**
 * ---------------------------------------------------------------------------
 * Memória de posição POR CAPÍTULO
 *
 * Por que existe: virar a página (ou voltar) trocava de capítulo e a pessoa
 * caía no VERSÍCULO 1 ao retornar — a posição só era lembrada no último
 * capítulo lido. Aqui cada capítulo guarda onde a pessoa parou, então ir e
 * voltar cai no mesmo versículo.
 *
 * São mantidos os 60 capítulos mais recentes (LRU por `ts`) — espaço de sobra
 * para ir, voltar e retomar depois, sem inchar o LocalStorage.
 * ---------------------------------------------------------------------------
 */
const LIMITE_POSICOES = 60;
const chaveDoCapitulo = (livroId, capitulo) => `${Number(livroId)}:${Number(capitulo)}`;

export function getPosicoesPorCapitulo() {
  const mapa = storageGetJSON(KEYS.posicoesPorCapitulo, {});
  return mapa && typeof mapa === 'object' && !Array.isArray(mapa) ? mapa : {};
}

/** Posição guardada de um capítulo (ou null se nunca foi lido/visitado). */
export function getPosicaoDoCapitulo(livroId, capitulo) {
  const entrada = getPosicoesPorCapitulo()[chaveDoCapitulo(livroId, capitulo)];
  return entrada && typeof entrada === 'object' ? entrada : null;
}

/** Guarda (ou atualiza) a posição de um capítulo. Devolve o que foi gravado. */
export function salvarPosicaoDoCapitulo(pos) {
  const livroId = Number(pos?.livro_id);
  const capitulo = Number(pos?.capitulo);
  if (!Number.isFinite(livroId) || livroId <= 0) return null;
  if (!Number.isFinite(capitulo) || capitulo <= 0) return null;

  const mapa = getPosicoesPorCapitulo();
  const registro = {
    livro_id: livroId,
    capitulo,
    versiculo_id: pos.versiculo_id == null ? null : Number(pos.versiculo_id) || null,
    scrollY: Number.isFinite(Number(pos.scrollY)) ? Math.round(Number(pos.scrollY)) : 0,
    ts: Date.now(),
  };
  mapa[chaveDoCapitulo(livroId, capitulo)] = registro;

  const chaves = Object.keys(mapa);
  if (chaves.length > LIMITE_POSICOES) {
    chaves
      .sort((a, b) => Number(mapa[a]?.ts || 0) - Number(mapa[b]?.ts || 0))
      .slice(0, chaves.length - LIMITE_POSICOES)
      .forEach((velha) => delete mapa[velha]);
  }
  storageSetJSON(KEYS.posicoesPorCapitulo, mapa);
  return registro;
}

export function limparIdentidadeLocal() {
  [KEYS.userId, KEYS.deviceId, KEYS.codigoAcesso, KEYS.prefs, KEYS.lastPosition, KEYS.posicoesPorCapitulo, KEYS.favoritos]
    .forEach(storageRemove);
}

export { KEYS as STORAGE_KEYS };
