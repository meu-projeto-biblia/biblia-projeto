/**
 * ============================================================================
 *  install.js — instalação do PWA (botão REAL de instalar)
 *
 *  Captura o `beforeinstallprompt` (Chromium: Android/desktop) e expõe um
 *  botão que abre o prompt nativo de instalação. No iOS (Safari) não existe
 *  prompt — devolvemos as instruções manuais (Compartilhar → Tela de Início).
 *
 *  Importante: importar este módulo cedo (main.js) para não perder o evento
 *  (ele dispara antes de o usuário abrir os Ajustes).
 * ============================================================================
 */

let promptDiferido = null;
let instaladoNestaSessao = false;
const ouvintes = new Set();

function avisar() {
  ouvintes.forEach((fn) => {
    try {
      fn();
    } catch {
      /* um ouvinte com erro não derruba os outros */
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (evento) => {
    evento.preventDefault(); // mostra o prompt só quando o usuário tocar no botão
    promptDiferido = evento;
    avisar();
  });
  window.addEventListener('appinstalled', () => {
    promptDiferido = null;
    instaladoNestaSessao = true; // já vale antes mesmo de reabrir em tela cheia
    avisar();
  });
}

/** Já está rodando como app instalado (tela cheia) ou acabou de instalar? */
export function estaInstalado() {
  if (instaladoNestaSessao) return true;
  try {
    return Boolean(window.matchMedia?.('(display-mode: standalone)').matches
      || window.navigator.standalone === true);
  } catch {
    return false;
  }
}

/**
 * O aplicativo está instalado NESTE aparelho? (Android: getInstalledRelatedApps)
 *
 * Serve para não surpreender: no navegador, ao pedir permissão de notificação,
 * o Android pode entregar a navegação para o app instalado. Com esta resposta
 * o painel avisa e oferece “Abrir o aplicativo” de propósito.
 */
export async function appInstaladoNoAparelho() {
  try {
    if (typeof navigator.getInstalledRelatedApps !== 'function') return false;
    const lista = await navigator.getInstalledRelatedApps();
    return Array.isArray(lista) && lista.length > 0;
  } catch {
    return false;
  }
}

/** O navegador ofereceu o prompt de instalação? (Android/desktop Chromium) */
export function podeInstalar() {
  return Boolean(promptDiferido);
}

/** iOS/iPadOS: instalação manual pelo menu Compartilhar. */
export function ehIOS() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/**
 * Abre o prompt nativo de instalação (um por captura — o evento não é reutilizável).
 * @returns {Promise<'instalado'|'recusado'|'indisponivel'>}
 */
export async function instalar() {
  if (!promptDiferido) return 'indisponivel';
  const evento = promptDiferido;
  promptDiferido = null;
  try {
    evento.prompt();
    const escolha = await evento.userChoice;
    avisar();
    return escolha?.outcome === 'accepted' ? 'instalado' : 'recusado';
  } catch {
    avisar();
    return 'indisponivel';
  }
}

/** Notifica quando o estado de instalação muda. Devolve função de cancelamento. */
export function aoMudarInstalacao(fn) {
  ouvintes.add(fn);
  return () => ouvintes.delete(fn);
}