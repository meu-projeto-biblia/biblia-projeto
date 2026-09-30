/**
 * ============================================================================
 *  testar-navegacao.mjs — testes do `src/utils/historico.js`
 *  (npm run test:navegacao)  ·  roda em Node puro, sem DOM
 *
 *  Cobre o bug relatado “botão de voltar sem retorno” e o comportamento atual:
 *    • abrir o leitor EMPILHA UMA entrada (o Android volta de verdade);
 *    • trocar de capítulo (swipe/botões/seletor) SUBSTITUI a entrada — o “voltar”
 *      cai direto na tela anterior (a Home tem o “Continuar” para retomar);
 *    • raiz do app preservada ao substituir (deep link nunca “cai fora”);
 *    • “‹” fecha a gaveta → volta na trilha → vai para a Home → avisa;
 *    • popstate do sistema fecha camada sem repintar a rota;
 *    • navegação com replace não cresce a trilha.
 * ============================================================================
 */
import { criarNavegacao } from '../src/utils/historico.js';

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

/** Histórico/location falsos o suficiente para exercitar o módulo. */
function fakeJanela(hashInicial = '#/') {
  const pilha = [{ state: null, hash: hashInicial }];
  let indice = 0;
  const janela = {
    location: {
      get hash() {
        return pilha[indice].hash;
      },
    },
    history: {
      pushState(state, _titulo, url) {
        pilha.splice(indice + 1);
        pilha.push({ state, hash: url });
        indice += 1;
      },
      replaceState(state, _titulo, url) {
        pilha[indice] = { state, hash: url };
      },
      back() {
        if (indice > 0) indice -= 1;
      },
      get state() {
        return pilha[indice].state;
      },
      get length() {
        return indice + 1;
      },
    },
  };
  return {
    janela,
    hash: () => pilha[indice].hash,
    estado: () => pilha[indice].state,
    tamanho: () => indice + 1,
    /** Evento popstate do estado ATUAL (uso após nav.voltar(), que já voltou). */
    eventoAtual: () => ({ state: pilha[indice].state }),
    /** Simula o botão físico do Android: volta 1 posição e devolve o popstate. */
    voltarSistema() {
      if (indice > 0) indice -= 1;
      return { state: pilha[indice].state };
    },
  };
}

function criarFake(hashInicial = '#/', { marcarRaiz = true } = {}) {
  const f = fakeJanela(hashInicial);
  const renders = [];
  const avisos = [];
  const nav = criarNavegacao({
    janela: f.janela,
    aoRenderizar: () => renders.push(f.hash()),
    aoVoltarSemTrilha: () => avisos.push('aviso'),
  });
  if (marcarRaiz) nav.marcarRaiz(); // simula o bootstrap do app
  return { ...f, nav, renders, avisos };
}

console.log('--- 1) abrir o leitor empilha 1 entrada; trocar de capítulo SUBSTITUI ---');
{
  const t = criarFake('#/');
  t.nav.ir('#/livro/19/23');
  verificar('rota do livro aplicada', t.hash() === '#/livro/19/23', t.hash());
  verificar('trilha interna = 1', t.nav.profundidade() === 1, String(t.nav.profundidade()));
  verificar('renderizou uma vez', t.renders.length === 1);

  // Troca de capítulo (swipe/botões/seletor) substitui a entrada do leitor.
  t.nav.substituir('#/livro/19/24');
  t.nav.substituir('#/livro/19/25');
  verificar('hash acompanha o último capítulo', t.hash() === '#/livro/19/25', t.hash());
  verificar('capítulos NÃO empilham (Home + leitor = 2 entradas)', t.tamanho() === 2, String(t.tamanho()));

  const acao = t.nav.voltar();
  verificar('“‹” cai direto na tela anterior (Home), sem andar capítulo por capítulo',
    acao === 'historico' && t.hash() === '#/', `${acao} ${t.hash()}`);
  verificar('aoPop manda renderizar', t.nav.aoPop(t.eventoAtual()) === 'rota-restaurada');
}

console.log('--- 2) deep link direto no capítulo (raiz preservada ao trocar capítulo) ---');
{
  const t = criarFake('#/livro/43/3');
  verificar('trilha interna = 0', t.nav.profundidade() === 0);
  t.nav.substituir('#/livro/43/4'); // troca de capítulo logo no deep link
  const acao = t.nav.voltar();
  verificar('“‹” leva para a Home mesmo após trocar capítulo (raiz preservada)',
    acao === 'home' && t.hash() === '#/', `${acao} ${t.hash()}`);
}

console.log('--- 3) já na Home: avisa em vez de ficar mudo ---');
{
  const t = criarFake('#/');
  const acao = t.nav.voltar();
  verificar('retorna “aviso”', acao === 'aviso', acao);
  verificar('callback de aviso disparado', t.avisos.length === 1);
}

console.log('--- 4) gaveta inferior participa do voltar ---');
{
  const t = criarFake('#/livro/19/23');
  let aberta = true;
  let fechamentos = 0;
  let fechamentosViaHistorico = 0;
  t.nav.registrarCamada({
    fechar: () => {
      if (!aberta) return false;
      fechamentos += 1;
      aberta = false;
      return true;
    },
    fecharViaHistorico: () => {
      if (!aberta) return false;
      fechamentosViaHistorico += 1;
      aberta = false;
      return true;
    },
  });
  const acao = t.nav.voltar();
  verificar('“‹” fecha a gaveta primeiro', acao === 'gaveta' && fechamentos === 1, acao);

  // Agora o cenário do botão físico do Android com a gaveta aberta:
  const t2 = criarFake('#/livro/19/23');
  let aberta2 = true;
  let viaHist = 0;
  t2.nav.registrarCamada({
    fechar: () => false,
    fecharViaHistorico: () => {
      if (!aberta2) return false;
      viaHist += 1;
      aberta2 = false;
      return true;
    },
  });
  const retorno = t2.nav.aoPop({ state: { app: true, rota: '#/livro/19/23' } });
  verificar('popstate fecha a gaveta sem repintar a rota', retorno === 'camada-fechada' && viaHist === 1, retorno);
  verificar('nenhum render extra foi disparado', t2.renders.length === 0, String(t2.renders.length));
}

console.log('--- 5) replace não cresce a trilha ---');
{
  const t = criarFake('#/livro/19/23');
  t.nav.ir('#/', { replace: true });
  verificar('rota trocada para a Home', t.hash() === '#/');
  verificar('trilha permanece 0', t.nav.profundidade() === 0);
  verificar('tamanho do histórico não cresceu', t.tamanho() === 1, String(t.tamanho()));
}

console.log('--- 6) abas (Ajustes/Favoritos) empilham e voltam ---');
{
  const t = criarFake('#/');
  t.nav.ir('#/ajustes');
  t.nav.ir('#/favoritos');
  verificar('duas abas empilhadas', t.nav.profundidade() === 2, String(t.nav.profundidade()));
  t.nav.voltar();
  verificar('volta para #/ajustes', t.hash() === '#/ajustes', t.hash());
  t.nav.aoPop(t.eventoAtual());
  t.nav.voltar();
  verificar('volta para a Home', t.hash() === '#/', t.hash());
  verificar('entrada atual é a raiz do app', t.nav.estaNaRaiz() === true);
  verificar('na raiz a Home, o “‹” avisa (não sai do app)', t.nav.voltar() === 'aviso');
  verificar('não houve back() extra na raiz', t.hash() === '#/', t.hash());
}

console.log('--- 7) rota limpa /painel (link sem “#”) ---');
{
  // URL = pathname + hash, como o navegador resolve replaceState('#/x').
  const aplicar = (atual, url) => {
    if (!url) return atual;
    if (url.startsWith('#')) return { ...atual, hash: url };
    const [caminho, hash] = url.split('#');
    return { pathname: caminho || atual.pathname, hash: hash ? `#${hash}` : '' };
  };
  const pilha = [{ state: null, url: { pathname: '/painel', hash: '' } }];
  let indice = 0;
  const janela = {
    location: {
      get hash() { return pilha[indice].url.hash; },
      get pathname() { return pilha[indice].url.pathname; },
      get search() { return ''; },
    },
    history: {
      pushState(state, _titulo, url) {
        pilha.splice(indice + 1);
        pilha.push({ state, url: aplicar(pilha[indice].url, url) });
        indice += 1;
      },
      replaceState(state, _titulo, url) {
        pilha[indice] = { state, url: aplicar(pilha[indice].url, url) };
      },
      back() {
        if (indice > 0) indice -= 1;
      },
      get state() {
        return pilha[indice].state;
      },
    },
  };
  const avisos = [];
  const nav = criarNavegacao({
    janela,
    aoRenderizar: () => {},
    aoVoltarSemTrilha: () => avisos.push('aviso'),
  });

  nav.marcarRaiz();
  verificar('raiz preserva a rota limpa (/painel sem “#”)',
    janela.location.pathname === '/painel' && janela.location.hash === '',
    `${janela.location.pathname}${janela.location.hash}`);
  verificar('entrada marcada como raiz', nav.estaNaRaiz() === true);

  nav.ir('#/ajustes');
  verificar('preserva a base /painel ao empilhar (/painel#/ajustes)',
    janela.location.pathname === '/painel' && janela.location.hash === '#/ajustes',
    `${janela.location.pathname}${janela.location.hash}`);

  nav.voltar();
  nav.aoPop({ state: janela.history.state });
  verificar('voltar de #/ajustes cai de novo no painel (não na Home)',
    janela.location.pathname === '/painel' && janela.location.hash === '',
    `${janela.location.pathname}${janela.location.hash}`);

  pilha.length = 0;
  pilha.push({ state: { app: true, raiz: true }, url: { pathname: '/painel', hash: '' } });
  indice = 0;
  const acao = nav.voltar();
  verificar('“‹” na raiz da rota limpa leva para a Home',
    acao === 'home' && janela.location.hash === '#/',
    `${acao} ${janela.location.pathname}${janela.location.hash}`);
  verificar('na raiz da rota limpa não dispara aviso de “já está na Home”', avisos.length === 0,
    String(avisos.length));
}

console.log(`\n════════ ${ok} verificações OK · ${falhas} falhas ════════`);
process.exit(falhas ? 1 : 0);
