/**
 * ============================================================================
 *  historico.js — navegação por hash com histórico REAL (sem DOM, testável)
 *
 *  Motivo: `location.hash = x` empilha entrada, mas `history.replaceState` NÃO.
 *  O bug relatado (“botão de voltar sem retorno”) vinha de abrir livro/capítulo
 *  com replaceState: o botão físico do Android saía do app e o “‹” da App Bar
 *  não voltava para a tela anterior.
 *
 *  Regras implementadas
 *    • ir(hash)            → pushState + render  (trilha interna cresce)
 *    • ir(hash, {replace}) → replaceState + render (sem crescer a trilha)
 *    • empilhar(hash)      → pushState sem render (entrar por uma tela)
 *    • substituir(hash)    → replaceState sem render (trocar de capítulo dentro
 *                            do leitor NÃO empilha: o “voltar” cai na tela anterior)
 *    • voltar()            → fecha gaveta → history.back() → Home → aviso
 *    • aoPop(evento)       → conta a volta e informa quem precisa fechar algo
 * ============================================================================
 */

export function criarNavegacao({
  janela = globalThis.window,
  aoRenderizar = () => {},
  aoVoltarSemTrilha = () => {},
  normalizar = (hash) => (hash.startsWith('#') ? hash : `#${hash}`),
} = {}) {
  let profundidade = 0; // entradas internas empilhadas
  let fecharCamada = null; // ex.: gaveta inferior (fechar pedindo volta ao histórico)
  let fecharCamadaViaHistorico = null; // idem, quando QUEM voltou foi o sistema

  const hashAtual = () => janela?.location?.hash || '';
  const historico = janela?.history;

  /** Marca a entrada atual como raiz do app (chamada no bootstrap). */
  function marcarRaiz() {
    if (!historico?.replaceState) return false;
    // Preserva o hash atual (deep link) e marca esta entrada como a raiz.
    historico.replaceState({ app: true, raiz: true }, '', hashAtual() || '#/');
    return true;
  }

  /** Estamos na entrada-raiz do app? (base do botão “voltar”) */
  function estaNaRaiz() {
    return Boolean((historico?.state || {}).raiz);
  }

  /** Empilha uma rota. @returns boolean true se realmente empilhou */
  function empilhar(hash) {
    const alvo = normalizar(hash);
    if (!historico || hashAtual() === alvo) return false;
    historico.pushState({ app: true, rota: alvo }, '', alvo); // NÃO dispara hashchange
    profundidade += 1;
    return true;
  }

  /** Substitui a rota atual (não cresce a trilha). Preserva a marca de raiz. */
  function substituir(hash) {
    const alvo = normalizar(hash);
    if (!historico || hashAtual() === alvo) return false;
    const raiz = Boolean((historico.state || {}).raiz);
    historico.replaceState({ app: true, rota: alvo, ...(raiz ? { raiz: true } : {}) }, '', alvo);
    return true;
  }

  /** Navega e renderiza (push ou replace). */
  function ir(hash, { replace = false } = {}) {
    if (replace) substituir(hash);
    else empilhar(hash);
    aoRenderizar();
  }

  /**
   * Botão “‹” da App Bar: nunca fica sem resposta.
   *  1) gaveta aberta → fecha
   *  2) entrada-raiz + hash diferente → vai para a Home
   *  3) entrada-raiz + já na Home → avisa
   *  4) qualquer outra → history.back() (há trilha interna de verdade)
   * @returns {'gaveta'|'historico'|'home'|'aviso'}
   */
  function voltar() {
    if (typeof fecharCamada === 'function' && fecharCamada() === true) return 'gaveta';
    const hash = hashAtual() || '#/';

    if (estaNaRaiz()) {
      if (hash !== '#/' && hash !== '') {
        ir('#/', { replace: true }); // deep link direto num capítulo, por ex.
        return 'home';
      }
      aoVoltarSemTrilha();
      return 'aviso';
    }

    if (typeof historico?.back === 'function') {
      historico.back();
      return 'historico';
    }
    ir('#/', { replace: true });
    return 'home';
  }

  /**
   * Trata o `popstate` (botão/gesto do sistema).
   * Fecha a camada sem mexer no histórico de novo; senão, re-renderiza a rota.
   * @returns {'camada-fechada'|'rota-restaurada'}
   */
  function aoPop(evento) {
    // Só conta como volta de rota quando o estado restaurado não é rota interna.
    if (!(evento?.state || {}).app) profundidade = Math.max(0, profundidade - 1);
    if (typeof fecharCamadaViaHistorico === 'function' && fecharCamadaViaHistorico() === true) {
      return 'camada-fechada';
    }
    aoRenderizar();
    return 'rota-restaurada';
  }

  return {
    ir,
    voltar,
    empilhar,
    substituir,
    aoPop,
    marcarRaiz,
    estaNaRaiz,
    profundidade: () => profundidade,
    /** Registra a camada (gaveta) para participar do “voltar”. */
    registrarCamada: ({ fechar, fecharViaHistorico } = {}) => {
      fecharCamada = typeof fechar === 'function' ? fechar : null;
      fecharCamadaViaHistorico = typeof fecharViaHistorico === 'function' ? fecharViaHistorico : null;
    },
  };
}
