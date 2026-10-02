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
  aoEmpilhar = () => {},
  normalizar = (hash) => (hash.startsWith('#') ? hash : `#${hash}`),
} = {}) {
  let profundidade = 0; // entradas internas empilhadas
  let fecharCamada = null; // ex.: gaveta inferior (fechar pedindo volta ao histórico)
  let fecharCamadaViaHistorico = null; // idem, quando QUEM voltou foi o sistema

  const hashAtual = () => janela?.location?.hash || '';
  const caminhoAtual = () => janela?.location?.pathname || '';
  const historico = janela?.history;

  /**
   * Rota atual do navegador, já como CAMINHO interno do app.
   *
   * O app passou a usar caminhos reais (`/`, `/painel`, `/livro/1/1`) — **sem
   * “#”** (pedido do dono: “deixe simples, apenas as reais”). Hashes antigos
   * (`/#/painel`) continuam **aceitos** para não quebrar links já salvos, mas
   * tudo o que o app empilha daqui pra frente é caminho.
   */
  function rotaDoNavegador() {
    const hash = hashAtual();
    if (hash) return normalizar(hash);
    return normalizar(caminhoAtual() || '/');
  }

  /**
   * Duas rotas apontam para o mesmo lugar? Compara IGNORANDO o “#”, para que
   * um link antigo (`/#/painel`) e o caminho novo (`/painel`) sejam a MESMA
   * rota — sem isso o app empilharia uma entrada “duplicada” na conversão.
   */
  function mesmaRota(a, b) {
    return String(a || '').replace(/^#/, '') === String(b || '').replace(/^#/, '');
  }

  /**
   * Compatibilidade com o modelo antigo (rotas por “#”), em que a base da pasta
   * precisava ser preservada antes de empilhar um hash. Com caminhos reais a
   * própria URL já é a rota — não há nada a lançar.
   */
  function lancarBase() {
    return false;
  }

  /** Marca a entrada atual como raiz do app (chamada no bootstrap). */
  function marcarRaiz() {
    if (!historico?.replaceState) return false;
    // Preserva o hash (deep link) ou a rota limpa (/painel) e marca como raiz.
    const atual = hashAtual() || `${caminhoAtual()}${janela?.location?.search || ''}` || '#/';
    historico.replaceState({ app: true, raiz: true }, '', atual);
    return true;
  }

  /** Estamos na entrada-raiz do app? (base do botão “voltar”) */
  function estaNaRaiz() {
    return Boolean((historico?.state || {}).raiz);
  }

  /** Empilha uma rota. @returns boolean true se realmente empilhou */
  function empilhar(hash) {
    lancarBase();
    const alvo = normalizar(hash);
    if (!historico || mesmaRota(rotaDoNavegador(), alvo)) return false;
    historico.pushState({ app: true, rota: alvo }, '', alvo); // caminho real, mesmo documento
    profundidade += 1;
    aoEmpilhar(); // o dono da trilha (main.js) sabe que há mais uma entrada nossa
    return true;
  }

  /** Substitui a rota atual (não cresce a trilha). Preserva a marca de raiz. */
  function substituir(hash) {
    lancarBase();
    const alvo = normalizar(hash);
    if (!historico || mesmaRota(rotaDoNavegador(), alvo)) return false;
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

    if (estaNaRaiz()) {
      if (rotaDoNavegador().replace(/^#/, '') !== '/') {
        ir('/', { replace: true }); // deep link (/painel, /livro/…) → Home
        return 'home';
      }
      aoVoltarSemTrilha();
      return 'aviso';
    }

    if (typeof historico?.back === 'function') {
      historico.back();
      return 'historico';
    }
    ir('/', { replace: true });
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
