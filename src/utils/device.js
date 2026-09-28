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
  prefs: 'biblia.prefs',
  lastPosition: 'biblia.last_position',
  favoritos: 'biblia.favoritos_cache',
  aiKeys: 'biblia.ai.keys',
  aiLog: 'biblia.ai.log',
  download: 'biblia.download_state',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
  const atual = storageGet(KEYS.userId, null);
  if (atual && UUID_RE.test(atual)) return atual;
  const novo = gerarUuid();
  storageSet(KEYS.userId, novo);
  return novo;
}

export function getDeviceId() {
  const atual = storageGet(KEYS.deviceId, null);
  if (atual) return atual;
  const novo = gerarUuid();
  storageSet(KEYS.deviceId, novo);
  return novo;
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

export function limparIdentidadeLocal() {
  [KEYS.userId, KEYS.deviceId, KEYS.prefs, KEYS.lastPosition, KEYS.favoritos].forEach(storageRemove);
}

export { KEYS as STORAGE_KEYS };
