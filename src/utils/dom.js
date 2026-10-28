/**
 * ============================================================================
 *  dom.js — utilitários de DOM (sem framework)
 *  Helpers enxutos usados por todos os componentes: criação de elementos,
 *  escape de HTML, toasts, barra de progresso e formatação.
 * ============================================================================
 */

/** Cria elementos: el('div', { class: 'x', onclick: fn }, 'texto', outroEl). */
export function el(tag, props = {}, ...filhos) {
  const node = document.createElement(tag);
  Object.entries(props || {}).forEach(([chave, valor]) => {
    if (valor == null || valor === false) return;
    if (chave === 'class' || chave === 'className') node.className = valor;
    else if (chave === 'dataset') Object.assign(node.dataset, valor);
    else if (chave === 'style' && typeof valor === 'object') Object.assign(node.style, valor);
    else if (chave === 'html') node.innerHTML = valor;
    else if (chave.startsWith('on') && typeof valor === 'function') {
      node.addEventListener(chave.slice(2).toLowerCase(), valor);
    } else if (chave === 'texto') node.textContent = valor;
    else node.setAttribute(chave, valor === true ? '' : String(valor));
  });
  filhos.flat(3).forEach((filho) => {
    if (filho == null || filho === false) return;
    node.append(filho instanceof Node ? filho : document.createTextNode(String(filho)));
  });
  return node;
}

/** Elemento a partir de uma string de HTML (primeiro filho). */
export function elDe(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild;
}

export function limpar(node) {
  if (node) node.replaceChildren();
  return node;
}

export function escaparHtml(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

/** Markdown mínimo (negrito/itálico/quebras) para as respostas da IA. */
export function markdownSimples(texto) {
  return escaparHtml(texto)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1<em>$2</em>')
    .replace(/\n/g, '<br />');
}

/** Toasts (feedback rápido). */
export function toast(mensagem, tipo = 'info', ms = 2800) {
  const host = document.getElementById('toast-host');
  if (!host) return null;
  const node = el('div', { class: `toast toast--${tipo}`, role: 'status' }, mensagem);
  host.append(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transform = 'translateY(8px)';
    node.style.transition = 'all .2s ease';
    setTimeout(() => node.remove(), 240);
  }, ms);
  return node;
}

/** Barra de progresso Material 3 reutilizável. */
export function barraProgresso(porcentagem, { grande = false, rotulo = null } = {}) {
  const valor = Math.max(0, Math.min(100, Number(porcentagem) || 0));
  const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
  wrap.append(
    el('div', { class: `progress${grande ? ' progress--grande' : ''}`, role: 'progressbar' },
      el('div', { class: 'progress__bar', style: { width: `${valor}%` } }),
    ),
    el('span', { class: 'progress__label' }, rotulo ?? `${valor}%`),
  );
  return wrap;
}

export function formatarData(ts) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString('pt-BR');
  }
}

export function formatarDuracao(segundos) {
  if (segundos == null) return '—';
  const s = Math.max(0, Math.round(segundos));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}min`;
}

export function numeroBr(n) {
  return Number(n || 0).toLocaleString('pt-BR');
}

/**
 * Atualiza o contexto do Painel Edge (título/subtítulo/botão voltar).
 *
 * O cabeçalho do app não existe mais: as mesmas informações agora aparecem no
 * “AGORA” do painel lateral. Mantemos o nome da função para não espalhar
 * mudanças por todas as telas — quem chama continua pensando em “título da
 * tela”, e o painel é o único lugar que precisa saber onde pintar.
 */
export function definirTitulo({ titulo, subtitulo, voltar = false, onVoltar } = {}) {
  const elTitulo = document.getElementById('edge-route-title');
  const elSub = document.getElementById('edge-route-subtitle');
  const btnVoltar = document.getElementById('btn-back');
  if (elTitulo && titulo) elTitulo.textContent = titulo;
  if (elSub && subtitulo !== undefined) elSub.textContent = subtitulo;
  if (btnVoltar) {
    btnVoltar.hidden = !voltar;
    // Nunca deixa o botão “mudo”: sem handler próprio, avisa o app para voltar.
    btnVoltar.onclick = voltar
      ? onVoltar || (() => document.dispatchEvent(new CustomEvent('biblia:voltar')))
      : null;
  }
  const area = document.getElementById('view');
  if (area && titulo) area.setAttribute('aria-label', titulo);
}

/** Debounce simples para campos de busca. */
export function debounce(fn, ms = 260) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
