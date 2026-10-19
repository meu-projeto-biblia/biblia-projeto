/**
 * ============================================================================
 *  aiService.js — Estudo com IA + FAILOVER/ROTAÇÃO DE CHAVES (Etapa 4)
 *
 *  • As chaves de API ficam no LocalStorage do aparelho (nunca no código).
 *  • `enviarRequisicaoEstudo()` percorre as chaves em ordem de prioridade e,
 *    se a prioritária falhar (401/403/429/5xx ou queda de rede), registra o
 *    erro no log, marca o status como 'erro' e tenta a próxima chave 'backup'
 *    automaticamente — em milissegundos, sem intervenção do usuário.
 *  • Health Checker: Verde = ativa (em uso), Amarelo = reserva, Vermelho = erro
 *    (com log detalhado).
 * ============================================================================
 */
import { storageGetJSON, storageSetJSON, STORAGE_KEYS } from '../utils/device.js';

const CHAVE_CHAVES = STORAGE_KEYS.aiKeys; // biblia.ai.keys
const CHAVE_LOG = STORAGE_KEYS.aiLog; // biblia.ai.log
const LIMITE_LOG = 200;
const COOLDOWN_429_MS = 60_000; // 429 → espera 1 min antes de tentar de novo

// ---------------------------------------------------------------------------
// Cota grátis é curta: (1) vale repetir a MESMA chave uma vez quando o provedor
// responde “limite por minuto”/fila; (2) resposta já gerada para a mesma
// pergunta + mesmo versículo sai do cache, sem gastar cota nenhuma.
// ---------------------------------------------------------------------------
const TENTATIVAS_POR_CHAVE = 2; // 1 tentativa + 1 repetição
const ESPERA_REPETICAO_MS = 3000;
const CHAVE_CACHE_IA = 'biblia.ai.cache';
const LIMITE_CACHE = 80;

// ---------------------------------------------------------------------------
// Limite de saída do “Estudar”.
// Por que 2000 e não 900: o prompt pede contexto, análise, original, aplicação
// e referências cruzadas — 900 tokens cortavam a resposta no meio da última
// seção (o provedor devolve `finish_reason: "length"`). Se ainda assim bater no
// teto, refazemos UMA vez com 4000 tokens; o texto cortado nunca vai para o cache.
// ---------------------------------------------------------------------------
const MAX_TOKENS_ESTUDO = 2000;
const MAX_TOKENS_REFACAO = 4000;
const TIMEOUT_ESTUDO_MS = 60_000;
const TIMEOUT_REFACAO_MS = 90_000;
const CACHE_VERSAO = 2; // v1 guardava respostas cortadas pelo limite antigo

/** Espera cancelável (fechar a gaveta interrompe sem travar nada). */
function esperar(ms, sinal) {
  return new Promise((resolver) => {
    const terminar = () => {
      clearTimeout(timer);
      sinal?.removeEventListener('abort', terminar);
      resolver();
    };
    const timer = setTimeout(terminar, ms);
    sinal?.addEventListener('abort', terminar, { once: true });
  });
}

/** Erro PASSAGEIRO do provedor? (a chave não está errada — o serviço está cheio). */
const erroPassageiro = (http) => [429, 503, 529, 408, 0].includes(http);

/** Chave do cache: mesma pergunta + mesmo versículo (contexto) = mesma resposta. */
function chaveDoCacheIA(pergunta, contexto) {
  const limpo = (texto) => String(texto || '').trim().toLowerCase().replace(/\s+/g, ' ');
  // A versão invalida respostas antigas (v1) que foram cortadas em 900 tokens.
  return `v${CACHE_VERSAO}|${limpo(pergunta)}|${limpo(contexto).slice(0, 140)}`;
}

/** Apaga as respostas guardadas (a próxima consulta pergunta tudo de novo). */
export function limparCacheIA() {
  storageSetJSON(CHAVE_CACHE_IA, {});
}

/** Quantas respostas estão guardadas no cache. */
export function totalCacheIA() {
  return Object.keys(storageGetJSON(CHAVE_CACHE_IA, {})).length;
}


/** Provedores pré-configurados (endpoints compatíveis com OpenAI Chat Completions). */
export const PROVEDORES = {
  deepseek: {
    id: 'deepseek',
    nome: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    modelo: 'deepseek-chat',
    docs: 'https://platform.deepseek.com/api_keys',
  },
  openai: {
    id: 'openai',
    nome: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    modelo: 'gpt-4o-mini',
    docs: 'https://platform.openai.com/api-keys',
  },
  groq: {
    id: 'groq',
    nome: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelo: 'openai/gpt-oss-120b',
    docs: 'https://console.groq.com/keys',
    docs: 'https://console.groq.com/keys',
  },
  openrouter: {
    id: 'openrouter',
    nome: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelo: 'deepseek/deepseek-chat',
    docs: 'https://openrouter.ai/keys',
  },
  mistral: {
    id: 'mistral',
    nome: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    modelo: 'mistral-small-latest',
    docs: 'https://console.mistral.ai/api-keys',
  },
  ollama: {
    id: 'ollama',
    nome: 'Ollama (local)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    modelo: 'llama3.1',
    docs: 'https://ollama.com/',
  },
};

/** Prompt de sistema do modo "Estudar". */
export const PROMPT_ESTUDO = `Você é um assistente de estudo bíblico evangélico, sóbrio e textual.
Responda em português do Brasil, em no máximo 6 parágrafos curtos, sempre citando a referência (ex.: Jo 3:16).
Estrutura sugerida: (1) contexto histórico-literário; (2) análise do texto ARC; (3) palavras-chave no original
(quando houver Textus Receptus); (4) aplicação prática; (5) referências cruzadas. Não invente versículos:
se não tiver certeza de uma citação, diga que é uma paráfrase.
Termine a resposta por inteiro: todas as seções devem ter frases completas, sem deixar o final pela metade.`;

// ---------------------------------------------------------------------------
// Log (base do Health Checker)
// ---------------------------------------------------------------------------
export function lerLog() {
  return storageGetJSON(CHAVE_LOG, []);
}

export function registrarLog(entrada) {
  const log = lerLog();
  log.unshift({ ts: Date.now(), ...entrada });
  storageSetJSON(CHAVE_LOG, log.slice(0, LIMITE_LOG));
  return log;
}

export function limparLog() {
  storageSetJSON(CHAVE_LOG, []);
}

// ---------------------------------------------------------------------------
// CRUD das chaves de IA (LocalStorage)
// ---------------------------------------------------------------------------
/** Lista as chaves sem expor o valor completo (apenas máscara). */
export function listarChaves() {
  const chaves = storageGetJSON(CHAVE_CHAVES, []);
  return chaves.map((c) => ({
    ...c,
    apiKeyMascarada: mascararChave(c.apiKey),
    statusVisual: statusVisual(c),
  }));
}

export function mascararChave(apiKey) {
  const k = String(apiKey || '');
  if (k.length <= 8) return '••••';
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

export function salvarChaves(chaves) {
  storageSetJSON(CHAVE_CHAVES, chaves);
  return chaves;
}

/**
 * Adiciona uma chave. `papel` = 'prioritaria' | 'backup'.
 * A primeira chave adicionada vira prioritária automaticamente.
 */
export function adicionarChave({
  provedor = 'deepseek',
  apiKey,
  modelo,
  papel = 'backup',
  nome,
  baseUrl,
  origem = 'manual',
}) {
  const preset = PROVEDORES[provedor] || PROVEDORES.deepseek;
  const chaves = storageGetJSON(CHAVE_CHAVES, []);
  const nova = {
    id: `k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    provedor,
    nome: nome || preset.nome,
    baseUrl: (baseUrl || preset.baseUrl).replace(/\/$/, ''),
    modelo: modelo || preset.modelo,
    apiKey: String(apiKey || '').trim(),
    papel: chaves.length === 0 ? 'prioritaria' : papel,
    origem,
    status: 'desconhecida',
    ultimoErro: null,
    ultimaLatenciaMs: null,
    atualizadoEm: null,
    criadoEm: Date.now(),
  };
  chaves.push(nova);
  salvarChaves(chaves);
  return nova;
}

export function atualizarChave(id, patch) {
  const chaves = storageGetJSON(CHAVE_CHAVES, []);
  const indice = chaves.findIndex((c) => c.id === id);
  if (indice < 0) return null;
  chaves[indice] = { ...chaves[indice], ...patch };
  salvarChaves(chaves);
  return chaves[indice];
}

export function removerChave(id) {
  const chaves = storageGetJSON(CHAVE_CHAVES, []).filter((c) => c.id !== id);
  // Garante que sempre exista uma prioritária quando houver chaves.
  if (chaves.length && !chaves.some((c) => c.papel === 'prioritaria')) chaves[0].papel = 'prioritaria';
  salvarChaves(chaves);
  return chaves;
}

/** Define a chave prioritária (a antiga prioritária vira backup). */
export function definirPrioritaria(id) {
  const chaves = storageGetJSON(CHAVE_CHAVES, []).map((c) => ({
    ...c,
    papel: c.id === id ? 'prioritaria' : 'backup',
  }));
  salvarChaves(chaves);
  return chaves;
}

/** Move a chave uma posição para cima/baixo (ordem de tentativa). */
export function moverChave(id, direcao = -1) {
  const chaves = storageGetJSON(CHAVE_CHAVES, []);
  const i = chaves.findIndex((c) => c.id === id);
  const j = i + direcao;
  if (i < 0 || j < 0 || j >= chaves.length) return chaves;
  [chaves[i], chaves[j]] = [chaves[j], chaves[i]];
  chaves.forEach((c, idx) => {
    c.papel = idx === 0 ? 'prioritaria' : 'backup';
  });
  salvarChaves(chaves);
  return chaves;
}

/**
 * Ordem de tentativa: prioritária → reservas → (chaves em cooldown por último).
 */
export function chavesEmOrdem() {
  const agora = Date.now();
  const chaves = storageGetJSON(CHAVE_CHAVES, []).filter((c) => c?.apiKey);
  const semCooldown = chaves.filter((c) => !c.cooldownAte || c.cooldownAte < agora);
  const emCooldown = chaves.filter((c) => c.cooldownAte && c.cooldownAte >= agora);
  return [
    ...semCooldown.filter((c) => c.papel === 'prioritaria'),
    ...semCooldown.filter((c) => c.papel !== 'prioritaria'),
    ...emCooldown,
  ];
}

/** Verde = ativa · Amarelo = reserva/instável · Vermelho = erro. */
export function statusVisual(chave) {
  if (!chave) return { cor: 'vermelho', rotulo: 'Sem chave', detalhe: 'Cadastre uma chave de API' };
  if (chave.status === 'instavel') {
    return {
      cor: 'amarelo',
      rotulo: 'Instável',
      detalhe: `${chave.ultimoErro || 'Provedor ocupado'} — tenta de novo sozinho`,
    };
  }
  if (chave.status === 'erro') {
    return {
      cor: 'vermelho',
      rotulo: 'Erro',
      detalhe: chave.ultimoErro || 'Falha na última requisição',
    };
  }
  if (chave.status === 'ativa') {
    return {
      cor: 'verde',
      rotulo: 'Ativa',
      detalhe: chave.ultimaLatenciaMs ? `${chave.ultimaLatenciaMs} ms` : 'Em uso',
    };
  }
  return { cor: 'amarelo', rotulo: 'Reserva', detalhe: 'Pronta para usar se a principal falhar' };
}

// ---------------------------------------------------------------------------
// Motor de requisição com FAILOVER / ROTAÇÃO DE CHAVES (Etapa 4.2)
// ---------------------------------------------------------------------------

function descreverHttp(status) {
  const mapa = {
    400: 'Requisição inválida',
    401: 'Chave inválida ou expirada (401)',
    402: 'Créditos esgotados (402)',
    403: 'Sem permissão para o modelo (403)',
    404: 'Endpoint/modelo não encontrado (404)',
    408: 'Timeout do provedor (408)',
    422: 'Payload rejeitado (422)',
    429: 'Limite de uso atingido (429)',
    500: 'Erro interno do provedor (500)',
    502: 'Bad gateway (502)',
    503: 'Serviço indisponível (503)',
    504: 'Gateway timeout (504)',
    529: 'Provedor sobrecarregado (529)',
  };
  return mapa[status] || `Falha HTTP ${status}`;
}

/** Uma chamada a um provedor compatível com OpenAI Chat Completions. */
async function chamarProvedor(
  chave,
  {
    mensagens,
    temperatura = 0.4,
    maxTokens = MAX_TOKENS_ESTUDO,
    timeoutMs = TIMEOUT_ESTUDO_MS,
    sinal,
  },
) {
  const inicio = performance.now();
  const controlador = new AbortController();
  const abortar = () => controlador.abort();
  sinal?.addEventListener('abort', abortar, { once: true });
  const timer = setTimeout(() => controlador.abort(), timeoutMs);

  try {
    const res = await fetch(`${chave.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${chave.apiKey}`,
      },
      body: JSON.stringify({
        model: chave.modelo,
        messages: mensagens,
        temperature: temperatura,
        max_tokens: maxTokens,
        stream: false,
      }),
      signal: controlador.signal,
    });

    const ms = Math.round(performance.now() - inicio);
    if (!res.ok) {
      let detalhe = '';
      try {
        const corpo = await res.json();
        detalhe = corpo?.error?.message || corpo?.message || '';
      } catch {
        detalhe = '';
      }
      return {
        ok: false,
        http: res.status,
        ms,
        erro: `${descreverHttp(res.status)}${detalhe ? ` — ${String(detalhe).slice(0, 160)}` : ''}`,
      };
    }

    const json = await res.json();
    const texto =
      json?.choices?.[0]?.message?.content ||
      json?.choices?.[0]?.text ||
      json?.candidates?.[0]?.content?.parts?.[0]?.text ||
      '';
    if (!texto) return { ok: false, http: 200, ms, erro: 'Resposta vazia do provedor' };
    // `length` = o provedor parou porque atingiu o teto de tokens. Sem isto a
    // gaveta mostrava a frase pela metade como se a resposta estivesse completa.
    const finishReason = json?.choices?.[0]?.finish_reason || null;
    return {
      ok: true,
      http: 200,
      ms,
      texto,
      finishReason,
      truncada: finishReason === 'length',
      modelo: json?.model || chave.modelo,
    };
  } catch (erro) {
    const ms = Math.round(performance.now() - inicio);
    const abortado = erro?.name === 'AbortError';
    return {
      ok: false,
      http: abortado ? 408 : 0,
      ms,
      erro: abortado ? 'Timeout: excedido o tempo limite' : `Falha de rede: ${erro?.message || erro}`,
    };
  } finally {
    clearTimeout(timer);
    sinal?.removeEventListener('abort', abortar);
  }
}

/**
 * Envia uma pergunta de estudo com FAILOVER AUTOMÁTICO entre as chaves.
 *
 * @param {{
 *   pergunta: string,
 *   contexto?: string,        // referência + texto do versículo
 *   historico?: Array<{role:string, content:string}>,
 *   onTentativa?: Function,   // eventos em tempo real para a UI
 *   sinal?: AbortSignal
 * }} opts
 * @returns {Promise<{ok:boolean, resposta:string, chave:object|null, tentativas:Array, ms:number, origem:string}>}
 */
export async function enviarRequisicaoEstudo({
  pergunta,
  contexto = '',
  historico = [],
  onTentativa,
  sinal,
} = {}) {
  const fila = chavesEmOrdem();
  const tentativas = [];
  const t0 = performance.now();

  // Cache primeiro: mesma pergunta + mesmo versículo não gasta cota de novo
  // (e continua respondendo mesmo com a cota grátis estourada).
  const idCache = chaveDoCacheIA(pergunta, contexto);
  const cache = storageGetJSON(CHAVE_CACHE_IA, {});
  const guardada = cache[idCache];
  if (guardada?.resposta) {
    registrarLog({
      evento: 'cache',
      mensagem: 'Resposta reaproveitada do cache — sem gastar cota do provedor.',
    });
    return {
      ok: true,
      resposta: guardada.resposta,
      incompleta: false,
      chave: null,
      tentativas,
      ms: 0,
      origem: 'cache',
      modelo: guardada.modelo,
    };
  }

  if (!fila.length) {
    registrarLog({
      evento: 'sem-chaves',
      mensagem: 'Nenhuma chave configurada; resposta heurística local.',
    });
    return {
      ok: true,
      resposta: estudoOffline(pergunta, contexto),
      incompleta: false,
      chave: null,
      tentativas,
      ms: 0,
      origem: 'offline',
    };
  }

  const mensagens = [
    { role: 'system', content: PROMPT_ESTUDO },
    ...(contexto ? [{ role: 'system', content: `Contexto do versículo:\n${contexto}` }] : []),
    ...historico,
    { role: 'user', content: pergunta },
  ];

  // Percorre prioritária → reservas. Antes de trocar de chave, repete UMA vez a
  // mesma quando o erro é de limite/fila (429/503/529): costuma passar em segundos.
  for (let i = 0; i < fila.length; i += 1) {
    const chave = fila[i];
    onTentativa?.({ tipo: 'tentando', chave, indice: i, total: fila.length });
    let resultado = await chamarProvedor(chave, { mensagens, sinal });
    for (let r = 1; r < TENTATIVAS_POR_CHAVE && !resultado.ok && erroPassageiro(resultado.http); r += 1) {
      registrarLog({
        evento: 'repetindo',
        chaveId: chave.id,
        provedor: chave.provedor,
        http: resultado.http,
        mensagem: `${chave.nome}: nova tentativa em ${ESPERA_REPETICAO_MS / 1000}s (HTTP ${resultado.http}).`,
      });
      onTentativa?.({ tipo: 'repetindo', chave, resultado, indice: i, total: fila.length });
      await esperar(ESPERA_REPETICAO_MS, sinal);
      if (sinal?.aborted) break;
      resultado = await chamarProvedor(chave, { mensagens, sinal });
    }

    if (resultado.ok) {
      let incompleta = Boolean(resultado.truncada);

      // Bateu no teto de tokens? Refaz UMA vez com o dobro do limite. Regenerar
      // é mais seguro do que emendar dois textos (evita palavra colada/repetida),
      // e a versão cortada não é mostrada nem guardada no cache.
      if (incompleta) {
        registrarLog({
          evento: 'resposta-cortada',
          chaveId: chave.id,
          provedor: chave.provedor,
          mensagem:
            `${chave.nome}: resposta atingiu ${MAX_TOKENS_ESTUDO} tokens; `
            + `refazendo com ${MAX_TOKENS_REFACAO}.`,
        });
        onTentativa?.({ tipo: 'refazendo', chave, indice: i, total: fila.length });
        const refeita = await chamarProvedor(chave, {
          mensagens,
          maxTokens: MAX_TOKENS_REFACAO,
          timeoutMs: TIMEOUT_REFACAO_MS,
          sinal,
        });
        if (refeita.ok) {
          // A completa vence, mesmo que seja mais curta; entre duas parciais,
          // fica a que trouxe mais conteúdo.
          if (!refeita.truncada) {
            resultado = refeita;
          } else if (String(refeita.texto || '').length >= String(resultado.texto || '').length) {
            resultado = refeita;
          }
          incompleta = Boolean(resultado.truncada);
        }
        // Se a refeita falhar, mantém a parcial e avisa na tela (`incompleta`).
      }

      atualizarChave(chave.id, {
        status: 'ativa',
        ultimoErro: null,
        ultimaLatenciaMs: resultado.ms,
        atualizadoEm: Date.now(),
        cooldownAte: null,
      });
      tentativas.push({
        chaveId: chave.id,
        nome: chave.nome,
        ok: true,
        http: 200,
        ms: resultado.ms,
        incompleta,
      });
      registrarLog({
        evento: 'sucesso',
        chaveId: chave.id,
        provedor: chave.provedor,
        http: 200,
        ms: resultado.ms,
        mensagem: `${chave.nome} respondeu em ${resultado.ms} ms`
          + (incompleta ? ' (resposta incompleta)' : ''),
      });
      if (incompleta) {
        registrarLog({
          evento: 'incompleta',
          chaveId: chave.id,
          provedor: chave.provedor,
          mensagem:
            `${chave.nome}: a resposta ainda atingiu o limite de tokens; `
            + 'não foi guardada no cache.',
        });
      }
      onTentativa?.({ tipo: 'sucesso', chave, resultado, indice: i, total: fila.length });
      // Resposta cortada NÃO entra no cache: senão a próxima consulta
      // reaproveitaria justamente o texto incompleto.
      if (!incompleta) {
        try {
          // Limpa entradas da versão antiga (v1), que podiam estar cortadas.
          const prefixo = `v${CACHE_VERSAO}|`;
          Object.keys(cache).forEach((id) => {
            if (!id.startsWith(prefixo)) delete cache[id];
          });
          cache[idCache] = {
            resposta: resultado.texto,
            modelo: resultado.modelo || chave.modelo,
            em: Date.now(),
          };
          const ids = Object.keys(cache);
          if (ids.length > LIMITE_CACHE) {
            ids
              .sort((a, b) => (cache[a].em || 0) - (cache[b].em || 0))
              .slice(0, ids.length - LIMITE_CACHE)
              .forEach((id) => delete cache[id]);
          }
          storageSetJSON(CHAVE_CACHE_IA, cache);
        } catch {
          /* sem espaço no aparelho: segue sem cache */
        }
      }
      return {
        ok: true,
        resposta: resultado.texto,
        incompleta,
        chave,
        tentativas,
        ms: Math.round(performance.now() - t0),
        origem: 'ia',
        modelo: resultado.modelo,
      };
    }

    // Falha: grava no log, marca o estado e vai para a próxima chave.
    // Limite/fila/queda (429/503/529/408/rede) é PASSAGEIRO: fica “instável”,
    // não “erro” — a chave continua na fila (o cooldown evita insistir agora).
    const precisaCooldown = resultado.http === 429 || resultado.http === 529;
    atualizarChave(chave.id, {
      status: erroPassageiro(resultado.http) ? 'instavel' : 'erro',
      ultimoErro: resultado.erro,
      ultimaLatenciaMs: resultado.ms,
      atualizadoEm: Date.now(),
      cooldownAte: precisaCooldown ? Date.now() + COOLDOWN_429_MS : null,
    });
    tentativas.push({
      chaveId: chave.id,
      nome: chave.nome,
      ok: false,
      http: resultado.http,
      ms: resultado.ms,
      erro: resultado.erro,
    });
    registrarLog({
      evento: 'erro',
      chaveId: chave.id,
      provedor: chave.provedor,
      http: resultado.http,
      ms: resultado.ms,
      mensagem: resultado.erro,
    });
    onTentativa?.({ tipo: 'erro', chave, resultado, indice: i, total: fila.length });
  }

  const bateuLimite = tentativas.some((t) => t.http === 429 || t.http === 503);
  registrarLog({
    evento: 'failover-esgotado',
    mensagem:
      `Todas as ${fila.length} chaves falharam; resposta offline entregue.` +
      (bateuLimite
        ? ' Dica: limite gratuito atingido — aguarde alguns minutos ou cadastre uma 2ª chave (ex.: Groq) em Ajustes → Chaves de IA.'
        : ''),
  });
  return {
    ok: true,
    resposta: estudoOffline(pergunta, contexto),
    incompleta: false,
    chave: null,
    tentativas,
    ms: Math.round(performance.now() - t0),
    origem: 'offline',
  };
}

// ---------------------------------------------------------------------------
// HEALTH CHECKER (Etapa 4.3) — Verde: Ativa · Amarelo: Reserva · Vermelho: Erro
// ---------------------------------------------------------------------------

/** Testa UMA chave com uma requisição leve (GET /models) e mede a latência. */
export async function verificarSaude(chaveId, { timeoutMs = 8000 } = {}) {
  const chave = storageGetJSON(CHAVE_CHAVES, []).find((c) => c.id === chaveId);
  if (!chave) return null;

  const inicio = performance.now();
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), timeoutMs);

  try {
    const res = await fetch(`${chave.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${chave.apiKey}` },
      signal: controlador.signal,
    });
    const ms = Math.round(performance.now() - inicio);

    if (!res.ok) {
      const detalhe = descreverHttp(res.status);
      const passageiro = erroPassageiro(res.status);
      atualizarChave(chave.id, {
        status: passageiro ? 'instavel' : 'erro',
        ultimoErro: detalhe,
        ultimaLatenciaMs: ms,
        atualizadoEm: Date.now(),
      });
      registrarLog({ evento: 'health-erro', chaveId: chave.id, http: res.status, ms, mensagem: detalhe });
      return {
        id: chave.id,
        cor: 'amarelo',
        rotulo: passageiro ? 'Instável' : 'Erro',
        detalhe,
        ms,
      };
    }

    atualizarChave(chave.id, {
      status: 'ativa',
      ultimoErro: null,
      ultimaLatenciaMs: ms,
      atualizadoEm: Date.now(),
      cooldownAte: null,
    });
    registrarLog({ evento: 'health-ok', chaveId: chave.id, http: 200, ms, mensagem: `Ativa em ${ms} ms` });
    return { id: chave.id, cor: 'verde', rotulo: 'Ativa', detalhe: `${ms} ms`, ms };
  } catch (erro) {
    const ms = Math.round(performance.now() - inicio);
    const mensagem =
      erro?.name === 'AbortError' ? 'Timeout no health check' : `Falha de rede: ${erro?.message || erro}`;
    // Timeout/rede é passageiro: fica amarelo, não vermelho.
    atualizarChave(chave.id, {
      status: 'instavel',
      ultimoErro: mensagem,
      ultimaLatenciaMs: ms,
      atualizadoEm: Date.now(),
    });
    registrarLog({ evento: 'health-erro', chaveId: chave.id, http: 0, ms, mensagem });
    return { id: chave.id, cor: 'vermelho', rotulo: 'Erro', detalhe: mensagem, ms };
  } finally {
    clearTimeout(timer);
  }
}

/** Testa todas as chaves em sequência (bom comportamento em rede móvel). */
export async function verificarSaudeTodas({ onProgresso } = {}) {
  const chaves = listarChaves();
  const resultados = [];
  for (let i = 0; i < chaves.length; i += 1) {
    onProgresso?.({ indice: i, total: chaves.length, chave: chaves[i] });
    // eslint-disable-next-line no-await-in-loop
    const resultado = await verificarSaude(chaves[i].id);
    if (resultado) resultados.push(resultado);
  }
  onProgresso?.({ indice: chaves.length, total: chaves.length, fim: true });
  return resultados;
}

/** Resumo pronto para a UI: contadores por cor + últimas entradas do log. */
export function resumoHealth() {
  const chaves = listarChaves();
  const contagem = { verde: 0, amarelo: 0, vermelho: 0 };
  const itens = chaves.map((c) => {
    const visual = statusVisual(c);
    contagem[visual.cor] += 1;
    return { ...c, ...visual };
  });
  const semChaves = chaves.length === 0;
  if (semChaves) contagem.vermelho = 0;

  return {
    chaves: itens,
    contagem,
    semChaves,
    saudavel: !semChaves && contagem.verde > 0,
    log: lerLog().slice(0, 30),
  };
}

// ---------------------------------------------------------------------------
// Fallback OFFLINE (sem chaves ou com todas falhando)
// ---------------------------------------------------------------------------
/** Gera um roteiro de estudo heurístico local, sem chamar nenhuma API. */
export function estudoOffline(pergunta, contexto = '') {
  const referencia = (contexto.match(/^[^\n]*/) || [''])[0].trim();
  const linhas = [];
  linhas.push(`**Estudo offline** — gerado no aparelho (nenhuma chave de IA respondeu).`);
  if (referencia) linhas.push(`\n**Texto base:** ${referencia}`);
  linhas.push('\n**1. Contexto**');
  linhas.push(
    '- Leia o capítulo inteiro para captar o fluxo do argumento antes de isolar o versículo.',
  );
  linhas.push('- Observe a perícope (título/subtítulo da ARC) que abre o bloco.');
  linhas.push('\n**2. Análise do texto (ARC)**');
  linhas.push('- Sublinhe os verbos principais: são a espinha dorsal do sentido.');
  linhas.push('- Compare com as referências cruzadas disponíveis na gaveta do versículo.');
  linhas.push('\n**3. Original / Textus Receptus**');
  linhas.push('- Toque em “Similaridade” para ver o grego do TR (quando cadastrado) e a tradução literal.');
  linhas.push('\n**4. Aplicação**');
  linhas.push('- Escreva uma frase de aplicação pessoal ligada ao texto (não ao tema em geral).');
  if (pergunta) linhas.push(`\n**Sua pergunta:** ${pergunta}`);
  linhas.push(
    '\n_Para respostas completas com IA, cadastre e teste as chaves em Ajustes → Chaves de IA._',
  );
  return linhas.join('\n');
}
