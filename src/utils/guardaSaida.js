/**
 * ============================================================================
 *  guardaSaida.js — o “aperte novamente para sair” (SEM DOM: dá para testar)
 *
 *  REGRA (definida pelo dono do app):
 *  o botão de voltar do aparelho só pode FECHAR O APP quando a tela visível
 *  não tem para onde voltar dentro do app:
 *
 *      • Home (a lista de livros)
 *      • Painel (a tela inicial do painel — é independente, não volta para a Bíblia)
 *      • Gate (a tela de autorização / “acesso restrito”)
 *
 *  Em QUALQUER outra tela (leitura, favoritos, ajustes…) o “voltar” é SEMPRE
 *  navegação interna — nunca conta para sair, mesmo apertando rápido várias
 *  vezes, com a gaveta aberta, com abas/sub-telas abertas ou depois de pular
 *  de capítulo por referência.
 *
 *  Como funciona: em cada tela-raiz deixamos UMA entrada-guarda no histórico
 *  (`{ app: true, saida: true }`). O “voltar” cai nela em vez de sair; aí:
 *      1º toque  → avisa “Aperte novamente para sair” e re-arma a guarda;
 *      2º toque (até `janelaMs`) → deixa sair de verdade — e NÃO re-arma
 *      (uma entrada nova fingiria histório e o app nunca fecharia: o sistema
 *      só fecha o app quando a trilha chega ao fim).
 *
 *  Dois casos que já derrubaram o app de verdade e por isso têm tratamento
 *  explícito aqui (itens 73 e 75 do README):
 *    • A tela que conta é a DESENHADA (`definirTela`, chamada por TODO caminho
 *      que desenha tela — inclusive o leitor, que abre sem passar pelo render
 *      da rota). Sem isso a guarda “achava” que a Home ainda estava na tela
 *      com o livro aberto: o aviso aparecia dentro do livro e o toque seguinte
 *      fechava o app.
 *    • Se um “voltar” cair na BASE do app (a entrada-raiz do histórico) com
 *      uma tela que tem para onde voltar, a resposta é `'home'`: o app vai
 *      para a Home em vez de deixar a pessoa ser empurrada para fora da
 *      leitura (a WebView no fim da trilha = o sistema fecha o app).
 * ============================================================================
 */

const TELAS_RAIZ_PADRAO = ['home', 'painel', 'gate'];

/**
 * @param {{ telasRaiz?: string[], janelaMs?: number }} opcoes
 * @returns {{
 *   definirTela: Function, telaVisivel: Function, naRaiz: Function,
 *   sincronizar: Function, aoPop: Function, estado: Function
 * }}
 */
export function criarGuardaDeSaida({
  telasRaiz = TELAS_RAIZ_PADRAO,
  janelaMs = 2000,
} = {}) {
  let visivel = 'home'; // a tela DESENHADA agora (fonte da verdade)
  let armada = false; // existe entrada-guarda no topo do histórico?
  let armadaPara = null; // para qual tela ela foi armada
  let ultimoAviso = 0; // quando avisamos “aperte novamente”
  let saindo = false; // o “sair” foi autorizado: a guarda não re-arma mais

  const naRaiz = () => telasRaiz.includes(visivel);

  return {
    /**
     * O desenho da tela informa qual tela está na frente (a fonte da verdade).
     * A pessoa voltou para dentro do app depois de um “sair” autorizado? A
     * guarda volta a valer normalmente.
     */
    definirTela(nome) {
      visivel = String(nome || 'home');
      if (!telasRaiz.includes(visivel)) saindo = false;
    },
    telaVisivel: () => visivel,
    naRaiz,

    /**
     * Chamado DEPOIS de cada desenho: garante a guarda nas telas-raiz e
     * DESARMA nas outras (uma guarda que ficou para trás no histórico não pode
     * disparar o “sair” quando o app está, por exemplo, dentro do livro).
     * Depois de um “sair” autorizado, não arma mais nada: a trilha precisa
     * chegar ao fim para o sistema poder fechar o app.
     * @returns {{ acao: 'armar'|'nada' }} quem chama faz o `history.pushState`
     */
    sincronizar() {
      if (!naRaiz() || saindo) {
        armada = false;
        armadaPara = null;
        return { acao: 'nada' };
      }
      if (armada && armadaPara === visivel) return { acao: 'nada' };
      armada = true;
      armadaPara = visivel;
      return { acao: 'armar' };
    },

    /**
     * Chegou um `popstate` (o “voltar” já andou no histórico).
     * @param {{ state?: object, telaAntes?: string }} evento
     *   state     = estado da entrada em que o “voltar” CAIU (o do topo agora);
     *   telaAntes = a tela que estava DESENHADA antes deste “voltar”.
     * @returns {'sair'|'avisar'|'home'|'nada'}
     *   'sair'   → segundo toque numa tela-raiz: pode fechar o app;
     *   'avisar' → primeiro toque numa tela-raiz: mostra o aviso e re-arma;
     *   'home'   → caiu na BASE do app com uma tela que tem para onde voltar:
     *              vai para a Home (nunca deixa sair daqui);
     *   'nada'   → navegação interna: o app só segue voltando.
     */
    aoPop({ state = {}, telaAntes = visivel } = {}) {
      armada = false;
      armadaPara = null;

      // Já autorizamos sair: o que vier agora é o sistema fechando o app.
      if (saindo) {
        ultimoAviso = 0;
        return 'nada';
      }

      // Fora das telas-raiz: navegação interna. Zera o aviso para que toques
      // rápidos DENTRO do app nunca somem para o “sair”.
      if (!telasRaiz.includes(telaAntes)) {
        ultimoAviso = 0;
        // Caiu na BASE do app (entrada-raiz, o PISO do app ou qualquer entrada
        // que o app NÃO empilhou — cobre a marca de raiz ausente: bootstrap
        // interrompido, entrada pelo painel, versão antiga em cache)? Com uma
        // tela que tem para onde voltar, o destino é a HOME: é o que faz o
        // “voltar” fechar o livro (e não o app/aba) — item 85 do README.
        const naBaseDoApp = Boolean(state.raiz) || Boolean(state.piso) || !state.app;
        return naBaseDoApp ? 'home' : 'nada';
      }

      // Numa tela-raiz: qualquer “voltar” que chegue aqui é toque de saída —
      // inclusive quando ele cai numa guarda antiga (senão o toque “some”).
      // A ÚNICA exceção é o “sair”: ele só é autorizado quando o “voltar” caiu
      // na BASE do app (a entrada-raiz do histórico). Sem isto, uma guarda
      // antiga no meio da trilha — o que acontece normalmente com o livro aberto
      // — conseguia autorizar o fechamento: era o “toque duplo para sair”
      // disparando DENTRO do livro (itens 73/75/78/83 do README).
      if (ultimoAviso && Date.now() - ultimoAviso < janelaMs) {
        const naBaseDoApp = Boolean(state.raiz) || !state.app;
        if (!naBaseDoApp) return 'avisar'; // conta como toque, mas NÃO sai
        ultimoAviso = 0;
        saindo = true; // autorizado: não re-armar (o sistema é quem fecha)
        return 'sair';
      }
      ultimoAviso = Date.now();
      return 'avisar';
    },

    /** Diagnóstico/testes. */
    estado: () => ({ visivel, armada, armadaPara, ultimoAviso, saindo, naRaiz: naRaiz() }),
  };
}

