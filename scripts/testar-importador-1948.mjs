/**
 * ============================================================================
 *  testar-importador-1948.mjs — testes do parser da ARC 1948 (sem internet)
 *  npm run test:importador
 *
 *  Garante as regras que fazem o texto ficar igual ao do leitor da CCB:
 *   • perícope centralizada vira `titulo_subtitulo` do versículo SEGUINTE;
 *   • selos de similaridade do leitor (“(57%)”) são removidos;
 *   • 1ª palavra em CAIXA ALTA (marca de parágrafo) vira Capitalizada,
 *     preservando o nome divino (SENHOR/DEUS…);
 *   • numeração dos versículos é lida de <p>N</p> (não do data-number).
 * ============================================================================
 */
import { parsearCapitulo, limparTexto, normalizarTipografia } from './baixar-ccb-1948.mjs';

let ok = 0;
let falhas = 0;
const verificar = (nome, condicao, extra = '') => {
  if (condicao) {
    ok += 1;
    console.log(`  ✅ ${nome}`);
  } else {
    falhas += 1;
    console.log(`  ❌ ${nome} ${extra}`);
  }
};

// ---------------------------------------------------------------- fixture
const HTML = `
<div class="versicle-description mb-4 mt-4" id="versicle-number-0"
  style="font-weight: bold; text-align: center;"
  data-action="click->versicle#onTapLine"
  data-id="21156" data-number="0"
  data-value="A criação do céu e da terra e de tudo o que neles se contém"
  data-endpoint="/livro/gen/1?v=1">
  A criação do céu e da terra e de tudo o que neles se contém
</div>
<div class="row">
  <div class="col versicle-description" id="versicle-number-1"
     data-action="click->versicle#onTapLine" data-id="21156" data-number="1"
     data-value="NO princípio criou Deus os céus e a terra. - Gên. 1:1" data-similar="95">
    <p>1</p>
    NO princípio criou Deus os céus e a terra.
    <div class="loadeds" id="loading-21156" style="display: none;"><div class="spinner-grow"></div></div>
    <div class="results" id="result-21156" style="display: none;"><p>0 palavras</p></div>
  </div>
  <div class="col versicle-description" id="versicle-number-2" data-number="2">
    <p>2</p>
    E a terra era sem forma e vazia; e <i>havia</i> trevas sobre a face do abismo. (57%)
    <div class="loadeds" style="display: none;"><div class="spinner-grow"></div></div>
  </div>
  <div class="versicle-description mb-4 mt-4" id="versicle-number-24"
    style="font-weight: bold; text-align: center;" data-number="24"
    data-value="A criação dos seres viventes.">
    A criação dos seres viventes.
  </div>
  <div class="col versicle-description" id="versicle-number-24b" data-number="24">
    <p>24</p>
    E disse Deus: Produza a terra alma vivente conforme a sua espécie.
  </div>
</div>
`;

console.log('--- 1) helpers de texto ---');
verificar('selo (57%) removido', normalizarTipografia('nada me faltará. (57%)') === 'nada me faltará.');
verificar('1ª palavra em caixa alta vira Capitalizada', normalizarTipografia('NO princípio criou') === 'No princípio criou');
verificar('nome divino preservado', normalizarTipografia('SENHOR é o meu pastor') === 'SENHOR é o meu pastor');
verificar('texto no meio intacto', normalizarTipografia('O SENHOR é o meu pastor') === 'O SENHOR é o meu pastor');
verificar('HTML removido', limparTexto('<p>1</p> texto <i>itálico</i>') === '1 texto itálico');
verificar('entidades decodificadas', limparTexto('a&nbsp;b &amp; c') === 'a b & c');

console.log('--- 2) parser do capítulo ---');
const versiculos = parsearCapitulo(HTML);
verificar('2 versículos extraídos (linhas com <p>N</p>)', versiculos.length === 3, `veio ${versiculos.length}`);
verificar('numeração lida do <p>', versiculos[0].numero === 1 && versiculos[1].numero === 2 && versiculos[2].numero === 24, JSON.stringify(versiculos.map((v) => v.numero)));
verificar('texto do v1 normalizado e sem referência', versiculos[0].texto === 'No princípio criou Deus os céus e a terra.', versiculos[0].texto);
verificar('requisição não vaza para o texto', !versiculos[0].texto.includes('Gên.') && !versiculos[0].texto.includes('95'), versiculos[0].texto);
verificar('selo removido no v2', versiculos[1].texto.endsWith('abismo.'), versiculos[1].texto);
verificar('tag <i> removida no v2', !versiculos[1].texto.includes('<'), versiculos[1].texto);
verificar('perícope atribuída ao versículo seguinte', versiculos[0].titulo_subtitulo === 'A criação do céu e da terra e de tudo o que neles se contém', String(versiculos[0].titulo_subtitulo));
verificar('versículo sem perícope fica com null', versiculos[1].titulo_subtitulo === null, String(versiculos[1].titulo_subtitulo));
verificar('segunda perícope também atribuída', versiculos[2].titulo_subtitulo === 'A criação dos seres viventes.', String(versiculos[2].titulo_subtitulo));
verificar('parágrafo marcado onde há perícope', versiculos[0].paragrafo === true && versiculos[1].paragrafo === false);
verificacao_final: {
  const vazios = versiculos.filter((v) => !v.texto.trim()).length;
  verificar('nenhum versículo vazio', vazios === 0, String(vazios));
}

console.log(`\n════════ ${ok} verificações OK · ${falhas} falhas ════════`);
process.exit(falhas ? 1 : 0);
