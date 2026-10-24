/**
 * ============================================================================
 *  robos.js — reconhece crawlers/robôs pelo User-Agent
 *
 *  Por quê: a portaria registra cada aparelho novo e dispara uma notificação.
 *  Crawlers (Googlebot, Google-Read-Aloud, Lighthouse, prévias de link etc.)
 *  executam o JS, recebem um UUID novo a cada visita e viravam “pedidos de
 *  acesso” aleatórios no celular do dono — mesmo sem nenhuma pessoa ali.
 *
 *  A MESMA lista está em `gate_eh_robo()` na migration
 *  `20261024_01_gate_robos.sql`. Se mudar aqui, mude lá também.
 * ============================================================================
 */

const PADROES = [
  'bot\\b',
  'crawler',
  'spider',
  'slurp',
  'headless',
  'lighthouse',
  'pagespeed',
  'read-aloud',
  'googlebot',
  'google-read-aloud',
  'google-inspectiontool',
  'googleother',
  'adsbot-google',
  'mediapartners-google',
  'apis-google',
  'feedfetcher-google',
  'bingbot',
  'bingpreview',
  'skypeuripreview',
  'yandex',
  'baiduspider',
  'duckduckbot',
  'semrush',
  'ahrefs',
  'mj12bot',
  'dotbot',
  'petalbot',
  'bytespider',
  'gptbot',
  'chatgpt-user',
  'claudebot',
  'anthropic-ai',
  'ccbot',
  'perplexitybot',
  'oai-searchbot',
  'amazonbot',
  'applebot',
  'facebookexternalhit',
  'facebot',
  'twitterbot',
  'linkedinbot',
  'slackbot',
  'discordbot',
  'telegrambot',
  'whatsapp',
  'vkshare',
  'curl\\/',
  'wget\\/',
  'python-requests',
  'python-urllib',
  'go-http-client',
  'java\\/',
  'okhttp',
  'axios\\/',
  'ia_archiver',
  'uptimerobot',
  'pingdom',
  'statuscake',
  'gtmetrix',
];

export const PADRAO_ROBO = new RegExp(PADROES.join('|'), 'i');

/**
 * @param {string} [userAgent] — por padrão, o UA do navegador.
 * @returns {boolean} true para crawler/robô conhecido.
 */
export function ehRobo(userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  return PADRAO_ROBO.test(String(userAgent || ''));
}
