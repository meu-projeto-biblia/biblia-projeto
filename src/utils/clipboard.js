/**
 * ============================================================================
 *  clipboard.js — Clipboard API com fallback (Etapa 6: ação "Copiar")
 * ============================================================================
 */

/**
 * Copia um texto para a área de transferência.
 * Ordem: Clipboard API → execCommand (WebViews antigas).
 * @returns {Promise<boolean>}
 */
export async function copiarTexto(texto) {
  const conteudo = String(texto ?? '');
  if (!conteudo) return false;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(conteudo);
      return true;
    }
  } catch (erro) {
    console.warn('[clipboard] Clipboard API indisponível:', erro?.message || erro);
  }

  // Fallback: textarea temporária + execCommand('copy')
  try {
    const area = document.createElement('textarea');
    area.value = conteudo;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch (erro) {
    console.warn('[clipboard] fallback falhou:', erro?.message || erro);
    return false;
  }
}

/** Copia uma lista de versículos, um por linha, com a referência na frente. */
export function formatarVersiculosParaCopia(versiculos, referenciaBase) {
  if (!Array.isArray(versiculos) || !versiculos.length) return '';
  return versiculos
    .map((v) => `${referenciaBase}:${v.numero} ${v.texto}`)
    .join('\n');
}

/** Monta a citação única padrão (usada na gaveta do versículo). */
/** Citação para copiar/compartilhar: texto, referência e a versão — simples. */
export function citarVersiculo(versiculo, referencia) {
  return `"${versiculo?.texto || ''}" (${referencia})\nBíblia ARC 1948`;
}
