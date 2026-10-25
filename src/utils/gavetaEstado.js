/**
 * ============================================================================
 *  gavetaEstado.js — o “cérebro” da gaveta inferior (SEM DOM: dá para testar)
 *
 *  POR QUE ESTE ARQUIVO EXISTE (leia antes de mexer na BottomSheet):
 *
 *  A gaveta recebe DOIS pedidos de “voltar” que se parecem, mas querem coisas
 *  diferentes — e foi misturando os dois que consertar um quebrava o outro:
 *
 *    • GESTO DE FECHAR DIRETO (toque no fundo, Esc)
 *        → FECHA a gaveta de uma vez (é “dispensar”, mesmo numa sub-tela).
 *
 *    • ✕ DO CABEÇALHO, “‹” DA BARRA DO APP, BOTÃO FÍSICO DO ANDROID e
 *      ARRASTAR PARA BAIXO
 *        → PASSO A PASSO dentro da gaveta:
 *             1º  sub-tela (Referências/Similaridade/Estudar) → OPÇÕES
 *             2º  opções → FECHA (a pessoa continua no capítulo)
 *             3º  → aí sim o histórico segue sozinho (tela anterior)
 *
 *  Como o ✕ (no passo final), o arrasto (no passo final) e o Android terminam
 *  os dois num `popstate`, o que separa os casos é a marca `pediuFechamento`:
 *  quem pediu a volta foi a PRÓPRIA gaveta (✕/arrasto) ou foi a pessoa
 *  (Android)? Sem essa marca os dois virariam o mesmo caminho — foi exatamente
 *  o bug de “✕ volta para as opções em vez de fechar”.
 *
 *  E o motivo de a gaveta usar o histórico (`history.back()`) em vez de só se
 *  esconder: assim NÃO sobra entrada fantasma na trilha (o próximo “voltar”
 *  volta de verdade, em vez de “engolir” um toque).
 *
 *  Este módulo só DECIDE (e guarda o estado); quem desenha é a BottomSheet.
 *  Toda transição está coberta por `npm run test:navegacao` (§12).
 * ============================================================================
 */

/**
 * Cria o estado da gaveta.
 * @returns {{
 *   abrir: Function, estaAberta: Function, vista: Function,
 *   mostrarSubTela: Function, mostrarAcoes: Function, marcarFechada: Function,
 *   pedirFechamento: Function, consumirPop: Function,
 *   pedidoDeFechamentoPendente: Function, descricao: Function
 * }}
 */
export function criarEstadoDaGaveta() {
  let aberta = false;
  let vista = 'acoes'; // 'acoes' (grade + Cor) | 'sub' (Referências/Similaridade/Estudar)
  let pediuFechamento = false; // fundo/Esc (ou o passo final do ✕/“‹”/arrasto) pediram: o próximo popstate só fecha

  return {
    /** Abre SEMPRE nas opções (estado limpo, sem pedido pendente). */
    abrir() {
      aberta = true;
      vista = 'acoes';
      pediuFechamento = false;
    },

    estaAberta: () => aberta,
    vista: () => vista,
    pedidoDeFechamentoPendente: () => pediuFechamento,

    /** A gaveta passou a mostrar uma sub-tela (Referências/Similaridade/Estudar). */
    mostrarSubTela() {
      if (aberta) vista = 'sub';
    },

    /** A gaveta voltou a mostrar as opções. */
    mostrarAcoes() {
      vista = 'acoes';
    },

    /**
     * Fechamento direto (sem passar pelo histórico) — usado quando a entrada da
     * gaveta não existe mais, ou quando a própria navegação já a consumiu.
     */
    marcarFechada() {
      aberta = false;
      vista = 'acoes';
      pediuFechamento = false;
    },

    /**
     * Gesto de fechar direto (toque no fundo, Esc).
     * Estes são “dispensar”: fecham de uma vez, mesmo numa sub-tela.
     * O arrastar para baixo NÃO usa este caminho: ele anda um passo por vez,
     * igual ao ✕/“‹” (ver `pedirVoltar`).
     * @returns {boolean} true = pode pedir a volta ao histórico;
     *   false = já havia um pedido a caminho (toque repetido é ignorado, para
     *   não consumir duas entradas do histórico de uma vez).
     */
    pedirFechamento() {
      if (!aberta || pediuFechamento) return false;
      pediuFechamento = true;
      return true;
    },

    /**
     * Um passo de “voltar” DENTRO da gaveta — usado pelo ✕ do cabeçalho, pelo
     * “‹” da barra, pelo botão do Android e pelo arrastar para baixo:
     *   • numa sub-tela → volta para as OPÇÕES (o histórico fica intacto);
     *   • nas opções    → FECHA (e a pessoa continua no capítulo).
     * @returns {'voltar-as-opcoes'|'fechar'|'ignorado'}
     *   'ignorado' = a gaveta está fechada, ou já há um fechamento a caminho.
     */
    pedirVoltar() {
      if (!aberta) return 'ignorado';
      if (vista === 'sub') {
        vista = 'acoes';
        return 'voltar-as-opcoes';
      }
      if (pediuFechamento) return 'ignorado';
      pediuFechamento = true;
      return 'fechar';
    },

    /**
     * Chegou um `popstate` (o histórico JÁ consumiu a entrada da gaveta).
     * @returns {'fechar'|'voltar-as-opcoes'|'nada'}
     *   'fechar'           → esconde a gaveta (a pessoa segue no capítulo);
     *   'voltar-as-opcoes' → só quando quem voltou foi a PESSOA (Android/“‹”) e
     *                        a gaveta estava numa sub-tela;
     *   'nada'             → a gaveta já estava fechada.
     */
    consumirPop() {
      const porGestoDeFechar = pediuFechamento;
      pediuFechamento = false;
      if (!aberta) return 'nada';
      if (!porGestoDeFechar && vista === 'sub') {
        vista = 'acoes';
        return 'voltar-as-opcoes';
      }
      aberta = false;
      vista = 'acoes';
      return 'fechar';
    },

    /** Estado atual em texto — usado nos testes e no diagnóstico. */
    descricao: () => `${aberta ? 'aberta' : 'fechada'} · ${vista}`,
  };
}
