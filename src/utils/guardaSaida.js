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
 *  vezes e mesmo com a gaveta aberta.
 *
 *  Como funciona: em cada tela-raiz deixamos UMA entrada-guarda no histórico
 *  (`{ app: true, saida: true }`). O “voltar” cai nela em vez de sair; aí:
 *      1º toque  → avisa “Aperte novamente para sair” e re-arma a guarda;
 *      2º toque (até `janelaMs`) → deixa sair de verdade.
 *
 *  Por que o estado é separado do main.js: dois bugs desta família já
 *  apareceram (a guarda disparando com o app no meio da leitura). Aqui a
 *  decisão é pura, testada em `npm run test:navegacao` (§13), e a tela que
 *  conta é a tela DESENHADA (`definirTela`, chamada pelo render) — nunca a URL,
 *  que pode estar desalinhada depois de fechar gaveta ou trocar de rota.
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
  let visivel = 'home'; // a tela DESENHADA agora
  let armada = false; // existe entrada-guarda no topo do histórico?
  let armadaPara = null; // para qual tela ela foi armada
  let ultimoAviso = 0; // quando avisamos “aperte novamente”

  const naRaiz = () => telasRaiz.includes(visivel);

  return {
    /** O render informa qual tela está desenhada (a fonte da verdade). */
    definirTela(nome) {
      visivel = String(nome || 'home');
    },
    telaVisivel: () => visivel,
    naRaiz,

    /**
     * Chamado DEPOIS de cada render: garante a guarda nas telas-raiz e
     * DESARMA nas outras (uma guarda que ficou para trás no histórico não pode
     * disparar o “sair” quando o app está, por exemplo, dentro do livro).
     * @returns {{ acao: 'armar'|'nada' }} quem chama faz o `history.pushState`
     */
    sincronizar() {
      if (!naRaiz()) {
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
     *   telaAntes = a tela que estava DESENHADA antes deste “voltar”.
     * @returns {'sair'|'avisar'|'armar'|'nada'}
     *   'sair'   → segundo toque numa tela-raiz: pode fechar o app;
     *   'avisar' → primeiro toque numa tela-raiz: mostra o aviso e re-arma;
     *   'armar'  → caiu numa guarda antiga: só re-arma (não conta);
     *   'nada'   → navegação interna: o app só segue voltando.
     */
    aoPop({ state = {}, telaAntes = visivel } = {}) {
      const eraArmada = armada;
      armada = false;
      armadaPara = null;

      // Fora das telas-raiz: navegação interna. Zera o aviso para que toques
      // rápidos DENTRO do app nunca somem para o “sair”.
      if (!telasRaiz.includes(telaAntes)) {
        ultimoAviso = 0;
        return 'nada';
      }

      // “Voltar” caiu numa guarda antiga (havia guarda no meio do caminho):
      // re-arma e NÃO conta como toque de saída.
      if (state.saida) return 'armar';

      // Não foi a nossa guarda (ex.: entrada-raiz do app).
      if (!eraArmada) return 'nada';

      if (ultimoAviso && Date.now() - ultimoAviso < janelaMs) {
        ultimoAviso = 0;
        return 'sair';
      }
      ultimoAviso = Date.now();
      return 'avisar';
    },

    /** Diagnóstico/testes. */
    estado: () => ({ visivel, armada, armadaPara, ultimoAviso }),
  };
}
