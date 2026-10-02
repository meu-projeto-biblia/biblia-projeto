/**
 * ============================================================================
 *  trilha.js — quantas entradas do APP existem acima da base do histórico
 *             (SEM DOM: dá para testar)
 *
 *  POR QUE ISTO EXISTE (leia antes de mexer):
 *  no Android/Chrome, quando o “voltar” chega ao FIM da trilha do histórico, quem
 *  fecha é o sistema — o app some (ou a aba fecha, no navegador). Era assim que o
 *  “voltar” DENTRO do livro fechava tudo, mesmo com a guarda de saída correta ✗.
 *
 *  Para impedir isso, o app precisa saber — sem adivinhar — se ainda tem entrada
 *  própria acima da base. A marca `raiz` no estado do histórico não bastava:
 *  ela pode faltar (link direto, fluxo que entra pelo painel, build antiga), e aí
 *  o piso da trilha não era reposto e o app ficava sem chão ✗.
 *
 *  Aqui a contagem é direta:
 *    • `registrarPush()` → o app empilhou uma entrada (rota, guarda, piso, gaveta)
 *    • `registrarPop(estado)` → o “voltar” caiu numa entrada:
 *         – entrada do app (e que não é a base) → desce 1;
 *         – entrada sem marca (`null`/externa) OU a base (`raiz`) → zera, porque
 *           daqui o próximo “voltar” já sairia do app.
 *
 *  Quem usa: `main.js` (guarda + piso), `historico.js` (rotas) e a gaveta.
 * ============================================================================
 */

export function criarTrilha() {
  let profundidade = 0;

  return {
    /** O app empilhou uma entrada. */
    registrarPush() {
      profundidade += 1;
      return profundidade;
    },

    /**
     * O “voltar” andou: recalcula a profundidade a partir da entrada em que caiu.
     * @param {{ app?: boolean, raiz?: boolean }|null} estado
     */
    registrarPop(estado) {
      const nossa = Boolean(estado && estado.app);
      const ehBase = Boolean(estado && estado.raiz);
      profundidade = nossa && !ehBase ? Math.max(0, profundidade - 1) : 0;
      return profundidade;
    },

    profundidade: () => profundidade,

    /** Usado quando a trilha é reconstruída (ex.: recarregar o app). */
    zerar() {
      profundidade = 0;
      return 0;
    },
  };
}
