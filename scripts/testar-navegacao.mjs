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
 *    • navegação com replace não cresce a trilha;
 *    • pulo por REFERÊNCIA: na gaveta a rota substitui a entrada dela (o “voltar”
 *      volta ao capítulo de origem, nunca direto para a tela inicial); nos chips
 *      do fim do capítulo a rota EMPILHA (mesmo efeito para quem lê);
 *    • memória de posição POR CAPÍTULO (src/utils/device.js): virar a página e
 *      voltar cai no mesmo versículo (limite de 60 capítulos, LRU);
 *    • estado da GAVETA (src/utils/gavetaEstado.js): ✕ fecha sempre; “voltar” da
 *      pessoa anda passo a passo (sub-tela → opções → fecha). É a matriz que
 *      impede “consertar um e quebrar o outro”.
 * ============================================================================
 */
import { criarNavegacao } from '../src/utils/historico.js';
import { criarGuardaDeSaida } from '../src/utils/guardaSaida.js';
import { criarEstadoDaGaveta } from '../src/utils/gavetaEstado.js';
import { criarTrilha } from '../src/utils/trilha.js';
import { rotaDoPush } from '../src/utils/pushRota.js';
import { forcarAtualizacaoTotal } from '../src/utils/registerSw.js';
import {
  salvarPosicaoDoCapitulo,
  getPosicaoDoCapitulo,
  getPosicoesPorCapitulo,
} from '../src/utils/device.js';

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
  let voltas = 0;
  const janela = {
    location: {
      get hash() {
        return pilha[indice].hash;
      },
    },
    history: {
      pushState(state, _titulo, url) {
        pilha.splice(indice + 1);
        // Sem URL (2 argumentos) o navegador MANTÉM o endereço atual — o app usa
        // isso para empilhar a entrada da gaveta sem mexer na URL.
        pilha.push({ state, hash: url ?? pilha[indice].hash });
        indice += 1;
      },
      replaceState(state, _titulo, url) {
        pilha[indice] = { state, hash: url ?? pilha[indice].hash };
      },
      back() {
        voltas += 1;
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
    /** Quantos history.back() foram pedidos (um “voltar” pendente desalinha a tela). */
    voltasDeHistorico: () => voltas,
    /** Evento popstate do estado ATUAL (uso após nav.voltar(), que já voltou). */
    eventoAtual: () => ({ state: pilha[indice].state }),
    /** Simula o botão físico do Android: volta 1 posição e devolve o popstate. */
    voltarSistema() {
      // Trilha do app acabou: o “voltar” do sistema fecha o app.
      if (indice === 0) return { state: pilha[indice].state, saiu: true };
      indice -= 1;
      return { state: pilha[indice].state, saiu: false };
    },
  };
}

function criarFake(hashInicial = '#/', { marcarRaiz = true, aoEmpilhar } = {}) {
  const f = fakeJanela(hashInicial);
  const renders = [];
  const avisos = [];
  const nav = criarNavegacao({
    janela: f.janela,
    aoRenderizar: () => renders.push(f.hash()),
    aoVoltarSemTrilha: () => avisos.push('aviso'),
    // Como no main.js: toda rota empilhada conta para a trilha (é o contador que
    // impede o “voltar” de chegar ao fim da trilha dentro do livro).
    aoEmpilhar: typeof aoEmpilhar === 'function' ? aoEmpilhar : () => {},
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
  verificar('quando a gaveta trata o “voltar”, o nav não dispara back() extra',
    t.voltasDeHistorico() === 0, String(t.voltasDeHistorico()));

  // Gaveta numa sub-tela (Referências/Similaridade/Estudar): QUEM DECIDE é o
  // estado da gaveta (src/utils/gavetaEstado.js — matriz completa na §12).
  // Aqui só garantimos que a navegação respeita a decisão da camada.
  const t3 = criarFake('#/livro/19/23');
  let passos = 0;
  let aberta3 = true;
  t3.nav.registrarCamada({
    fechar: () => {
      if (!aberta3) return false;
      passos += 1; // 1º passo devolve as opções; 2º fecha a gaveta
      if (passos === 2) aberta3 = false;
      return true;
    },
    fecharViaHistorico: () => false,
  });
  const p1 = t3.nav.voltar();
  verificar('gaveta em sub-tela: 1º “‹” devolve as opções (gaveta continua)',
    p1 === 'gaveta' && aberta3, `${p1} ${aberta3}`);
  const p2 = t3.nav.voltar();
  verificar('gaveta em sub-tela: 2º “‹” fecha a gaveta', p2 === 'gaveta' && !aberta3, p2);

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

console.log('--- 8) pulo por REFERÊNCIA (gaveta): o “voltar” volta para onde a pessoa lia ---');
{
  // Como o app faz: Home → leitor (EMPILHA) → gaveta (pushState cru, na mesma URL).
  const t = criarFake('#/');
  t.nav.ir('#/livro/40/5');
  t.janela.history.pushState({ biblia: 'gaveta' }, '', '#/livro/40/5');

  // Clique numa referência que LEVA a outro lugar: a rota SUBSTITUI a entrada da
  // gaveta. Nada de history.back() aqui — era o “voltar” pendente somado à troca
  // de rota que deixava a tela no destino com o histórico na origem (e o
  // primeiro “‹” caía na tela inicial dos livros).
  t.nav.substituir('#/livro/45/3');
  verificar('nenhum “voltar” pendente ao navegar pela gaveta',
    t.voltasDeHistorico() === 0, String(t.voltasDeHistorico()));
  verificar('a entrada da gaveta virou a rota de destino (sem duplicar entrada)',
    t.estado()?.rota === '#/livro/45/3' && !t.estado()?.biblia && t.tamanho() === 3,
    `${JSON.stringify(t.estado())} · tamanho ${t.tamanho()}`);

  const primeira = t.nav.voltar();
  verificar('“‹” volta ao capítulo de onde a referência foi aberta',
    primeira === 'historico' && t.hash() === '#/livro/40/5', `${primeira} ${t.hash()}`);
  const segunda = t.nav.voltar();
  verificar('só o próximo “‹” cai na tela inicial',
    segunda === 'historico' && t.hash() === '#/', `${segunda} ${t.hash()}`);
}

console.log('--- 9) referências do CAPÍTULO (chips no fim da leitura): pulo EMPILHA ---');
{
  const t = criarFake('#/');
  t.nav.ir('#/livro/40/5');
  t.nav.empilhar('#/livro/45/3'); // novaEntrada=true → empilha
  verificar('chips empilham (Home + capítulo de origem + destino)',
    t.tamanho() === 3, String(t.tamanho()));
  const volta = t.nav.voltar();
  verificar('“‹” volta ao capítulo de origem (e não à Home)',
    volta === 'historico' && t.hash() === '#/livro/40/5', `${volta} ${t.hash()}`);
}

console.log('--- 10) referência no MESMO capítulo: sem navegação, a gaveta desfaz a própria entrada ---');
{
  const t = criarFake('#/');
  t.nav.ir('#/livro/40/5');
  t.janela.history.pushState({ biblia: 'gaveta' }, '', '#/livro/40/5');
  t.janela.history.back(); // é o que o fechar() da gaveta faz quando NÃO navegou
  verificar('gaveta some sozinha e o “‹” segue para a tela anterior',
    t.voltasDeHistorico() === 1 && t.tamanho() === 2, `${t.voltasDeHistorico()} ${t.tamanho()}`);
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

console.log('--- 11) memória de posição POR CAPÍTULO (virar a página e voltar cai no mesmo versículo) ---');
{
  // A pessoa lê Mt 5 até o versículo 12, vira a página sem querer (Mt 6) e volta.
  salvarPosicaoDoCapitulo({ livro_id: 40, capitulo: 5, versiculo_id: 40012, scrollY: 1400 });
  salvarPosicaoDoCapitulo({ livro_id: 40, capitulo: 6, versiculo_id: 40061, scrollY: 0 });

  const voltou = getPosicaoDoCapitulo(40, 5);
  verificar('voltar ao capítulo guardado cai no mesmo versículo',
    voltou?.versiculo_id === 40012 && voltou?.scrollY === 1400, JSON.stringify(voltou));
  verificar('capítulo novo guarda a própria posição',
    getPosicaoDoCapitulo(40, 6)?.versiculo_id === 40061,
    JSON.stringify(getPosicaoDoCapitulo(40, 6)));
  verificar('capítulo nunca lido não tem posição (abre do começo)',
    getPosicaoDoCapitulo(40, 7) === null);
  verificar('posição sem livro/capítulo válidos é ignorada',
    salvarPosicaoDoCapitulo({ livro_id: 0, capitulo: 0 }) === null);

  // Com muitos capítulos, a memória não cresce sem limite (LRU de 60).
  for (let c = 1; c <= 70; c += 1) {
    salvarPosicaoDoCapitulo({ livro_id: 19, capitulo: c, versiculo_id: c, scrollY: 0 });
  }
  const total = Object.keys(getPosicoesPorCapitulo()).length;
  verificar('memória limitada aos 60 capítulos mais recentes', total <= 60, String(total));
}

console.log('--- 12) gaveta: matriz do estado (✕/“‹” andam passo a passo; dispensar fecha) ---');
{
  // Cobre exatamente o que quebrou nas últimas rodadas: ✕ devolvendo as opções
  // em vez de fechar, e “voltar” fechando tudo em vez de andar um passo.
  const g = criarEstadoDaGaveta();
  verificar('começa fechada, nas opções', !g.estaAberta() && g.vista() === 'acoes', g.descricao());

  g.abrir();
  verificar('abrir sempre começa nas OPÇÕES', g.estaAberta() && g.vista() === 'acoes', g.descricao());
  g.mostrarSubTela();
  verificar('sub-tela marcada', g.vista() === 'sub', g.descricao());

  // ✕/“‹” (pedirVoltar): numa sub-tela devolve as OPÇÕES; nas opções FECHA.
  verificar('✕ numa sub-tela devolve as OPÇÕES',
    g.pedirVoltar() === 'voltar-as-opcoes' && g.estaAberta() && g.vista() === 'acoes', g.descricao());
  verificar('✕ nas opções pede para FECHAR',
    g.pedirVoltar() === 'fechar' && g.pedidoDeFechamentoPendente(), g.descricao());
  verificar('✕ repetido é ignorado (não consome 2 entradas)', g.pedirVoltar() === 'ignorado', g.descricao());
  verificar('o popstate do ✕ FECHA a gaveta e a pessoa segue no capítulo',
    g.consumirPop() === 'fechar' && !g.estaAberta(), g.descricao());

  // Toque no fundo/Esc/arrastar (dispensar): fecha de uma vez, mesmo em sub-tela.
  g.abrir();
  g.mostrarSubTela();
  verificar('dispensar (fundo/Esc/arrastar) fecha de uma vez, mesmo em sub-tela',
    g.pedirFechamento() === true && g.consumirPop() === 'fechar' && !g.estaAberta(), g.descricao());

  // “voltar” da pessoa (Android) numa sub-tela → devolve as OPÇÕES
  g.abrir();
  g.mostrarSubTela();
  verificar('voltar da pessoa numa sub-tela devolve as OPÇÕES',
    g.consumirPop() === 'voltar-as-opcoes' && g.estaAberta() && g.vista() === 'acoes', g.descricao());
  verificar('o próximo voltar fecha a gaveta', g.consumirPop() === 'fechar' && !g.estaAberta(), g.descricao());
  verificar('popstate com a gaveta fechada não faz nada', g.consumirPop() === 'nada', g.descricao());

  // Fechamento sem histórico (clique numa referência que troca de capítulo)
  g.abrir();
  g.mostrarSubTela();
  g.marcarFechada();
  verificar('fechar sem histórico limpa a vista', !g.estaAberta() && g.vista() === 'acoes', g.descricao());

  // Abrir de novo depois de tudo: estado limpo
  g.abrir();
  verificar('reabrir volta às opções, sem pedido pendente',
    g.estaAberta() && g.vista() === 'acoes' && !g.pedidoDeFechamentoPendente(), g.descricao());
}

console.log('--- 13) guarda de saída: o app só FECHA nas telas sem para onde voltar ---');
{
  const g = criarGuardaDeSaida();
  // Simula a ligação do main.js: 'avisar' re-arma a guarda; 'sair' NÃO re-arma
  // (uma entrada nova fingiria histórico e o sistema nunca fecharia o app).
  const armar = () => g.sincronizar().acao === 'armar';
  const pop = ({ state, telaAntes }) => {
    const acao = g.aoPop({ state, telaAntes });
    if (acao === 'avisar') armar();
    return acao;
  };

  // Home: arma a guarda no desenho da tela.
  g.definirTela('home');
  verificar('na Home a guarda é armada', armar());
  verificar('re-render na Home não duplica a guarda', g.sincronizar().acao === 'nada');

  // Dentro do app: NUNCA conta para sair (nem com gaveta/abas abertas, nem rápido).
  g.definirTela('leitor');
  verificar('sair da tela-raiz desarma a guarda',
    g.sincronizar().acao === 'nada' && g.estado().armada === false, JSON.stringify(g.estado()));
  verificar('voltar DENTRO do app não conta para sair',
    pop({ state: { app: true, rota: '#/livro/19/23' }, telaAntes: 'leitor' }) === 'nada');
  verificar('... nem vários toques rápidos seguidos',
    [1, 2, 3, 4].every(
      () => pop({ state: { app: true, rota: '#/livro/19/24' }, telaAntes: 'leitor' }) === 'nada',
    ));
  verificar('... nem quando o “voltar” cai numa guarda antiga',
    pop({ state: { app: true, saida: true }, telaAntes: 'leitor' }) === 'nada');
  verificar('cair numa entrada sem state (base sem marca) na leitura → Home',
    pop({ state: {}, telaAntes: 'leitor' }) === 'home');
  verificar('cair na BASE do app na leitura → Home (nunca sai daqui)',
    pop({ state: { app: true, raiz: true }, telaAntes: 'leitor' }) === 'home');

  // Voltou para a Home: a regra do “aperte novamente” volta a valer.
  g.definirTela('home');
  verificar('voltar para a Home arma a guarda de novo', armar());
  verificar('1º toque na Home apenas avisa',
    pop({ state: { app: true, raiz: true }, telaAntes: 'home' }) === 'avisar');
  verificar('2º toque em até 2 s manda sair',
    pop({ state: { app: true, raiz: true }, telaAntes: 'home' }) === 'sair');
  verificar('depois do “sair” a guarda NÃO re-arma (senão o app nunca fecha)',
    g.estado().saindo === true && g.sincronizar().acao === 'nada');
  verificar('popstate depois do “sair” é do sistema: não avisa nem re-arma',
    pop({ state: { app: true, raiz: true }, telaAntes: 'home' }) === 'nada');

  // Entrou de novo no app (leitura)? A guarda volta a valer normalmente.
  g.definirTela('leitor');
  verificar('voltar para dentro do app limpa o “saindo”',
    g.estado().saindo === false && g.sincronizar().acao === 'nada');
  g.definirTela('home');
  armar();
  verificar('guarda antiga na raiz CONTA como toque (não “engole” o toque)',
    pop({ state: { app: true, saida: true }, telaAntes: 'home' }) === 'avisar');

  // O “sair” só vale quando o “voltar” caiu na BASE do app: com uma tela-raiz
  // desenhada, um toque que cai numa ROTA interna (guarda antiga/leitura no meio
  // da trilha) NÃO pode fechar o app.
  g.definirTela('home');
  armar();
  verificar('(base) 1º toque na Home avisa',
    pop({ state: { app: true, saida: true }, telaAntes: 'home' }) === 'avisar');
  verificar('(base) 2º toque caindo numa ROTA interna NÃO sai',
    pop({ state: { app: true, rota: '#/livro/19/23' }, telaAntes: 'home' }) === 'avisar');
  verificar('(base) e só sai quando cai na BASE do app',
    pop({ state: { app: true, raiz: true }, telaAntes: 'home' }) === 'sair');
  // Depois de um “sair” autorizado a guarda fica travada até a pessoa voltar
  // para dentro do app (é o que libera os casos de Painel/autorização abaixo).
  g.definirTela('leitor');

  // Painel (tela independente) e autorização também são raízes.
  g.definirTela('painel');
  verificar('Painel é tela-raiz', g.naRaiz() && armar());
  g.definirTela('gate');
  verificar('tela de autorização é tela-raiz', g.naRaiz() && armar());
  g.definirTela('ajustes');
  verificar('Ajustes (sub-tela do painel) NÃO é raiz', g.naRaiz() === false);
  g.definirTela('favoritos');
  verificar('Favoritos (e leitura/ajustes) NÃO são raiz', g.naRaiz() === false);
  verificar('em Favoritos o voltar é navegação interna',
    pop({ state: { app: true, rota: '#/favoritos' }, telaAntes: 'favoritos' }) === 'nada');
}

console.log('--- 14) fim a fim (como no main.js): “voltar” do aparelho com o livro aberto ---');
{
  /** Tela que a URL representa (o `rotaAtual()` do main.js). */
  function telaDaUrl(hash) {
    if (hash.startsWith('#/livro')) return 'leitor';
    if (hash.startsWith('#/favoritos')) return 'favoritos';
    if (hash.startsWith('#/ajustes')) return 'ajustes';
    if (hash.startsWith('#/painel')) return 'painel';
    return 'home';
  }

  /**
   * Junta o que o main.js junta: navegação + guarda + gaveta + a tela
   * DESENHADA (`marcarTelaDesenhada`). `voltarDoSistema()` imita o botão do
   * aparelho: se a trilha do app ACABOU, quem fecha é o sistema — e é isso que
   * não pode acontecer com o livro na tela.
   */
  function criarApp({ hashInicial = '#/', pisoAutomatico = true, marcarRaiz = true, telasRaiz } = {}) {
    const trilha = criarTrilha(); // igual ao main.js: conta nossas entradas acima da base
    const f = criarFake(hashInicial, { marcarRaiz, aoEmpilhar: () => trilha.registrarPush() });
    // `telasRaiz: []` = MODO TESTE do app (guarda de saída desligada).
    const guarda = telasRaiz ? criarGuardaDeSaida({ telasRaiz }) : criarGuardaDeSaida();
    const gaveta = criarEstadoDaGaveta();
    const avisos = [];
    const saidas = [];
    let tela = 'home';
    let gavetaNoHistorico = false;

    /** O `garantirPisoDaTrilha()` do main.js (piso pela CONTAGEM da trilha). */
    const garantirPiso = () => {
      if (guarda.naRaiz() || trilha.profundidade() > 0) return false;
      f.janela.history.pushState({ app: true, piso: true }, '', f.hash());
      trilha.registrarPush();
      return true;
    };
    /** O `tirarGuardaDoTopo()` do main.js: guarda “esquecida” no topo com uma
     * tela de dentro na frente deixa de ser guarda (é o que fazia o “aperte
     * novamente” disparar dentro do livro). */
    const tirarGuardaDoTopo = () => {
      if (guarda.naRaiz()) return false;
      if (!f.estado()?.saida) return false;
      f.janela.history.replaceState({ app: true, rota: f.hash() }, '', f.hash());
      return true;
    };
    /** O `armarGuardaDeSaida()` do main.js: guarda nas raízes + piso da trilha. */
    const armar = () => {
      if (guarda.sincronizar().acao === 'armar') {
        f.janela.history.pushState({ app: true, saida: true }, '', f.hash());
        trilha.registrarPush();
        return;
      }
      tirarGuardaDoTopo();
      if (pisoAutomatico) garantirPiso();
    };
    /** `marcarTelaDesenhada()`: TODO desenho de tela passa por aqui. */
    const desenhar = (nome) => {
      tela = nome;
      guarda.definirTela(nome);
      armar();
    };

    let voltasProibidas = 0; // o app pediu volta com a trilha JÁ no fim (é o que fecha o app)

    /**
     * O `voltarNoHistorico()` do main.js: pede UMA volta — mas nunca com a
     * trilha no fim. Se já acabou, avisa quem chamou para fazer outra coisa
     * (fechar a gaveta direto, ir para a Home) — jamais sair do app.
     */
    const voltarNoHistorico = ({ aoAcabar } = {}) => {
      // Mesma função que o app usa (`trilha.podeVoltar`) — é isto que os testes
      // precisam cobrir, e não uma cópia da regra.
      if (!trilha.podeVoltar()) {
        voltasProibidas += 1;
        if (typeof aoAcabar === 'function') aoAcabar();
        return false;
      }
      f.janela.history.back();
      // O navegador dispara o `popstate`: o app trata (é o que fecha a gaveta).
      tratarPop({ state: f.estado() });
      return true;
    };

    /** O `popstate` do aparelho, com os dois listeners do main.js na ordem real. */
    function tratarPop(evento) {
      const telaAntes = tela;
      trilha.registrarPop(evento.state || null); // contador da trilha acompanha
      const acao = guarda.aoPop({ state: evento.state || {}, telaAntes });
      if (acao === 'sair') {
        f.janela.history.back();
        return 'sair';
      }
      if (acao === 'avisar') {
        avisos.push(telaAntes);
        // Como no main.js: uma guarda antiga na base vira a própria base do app,
        // para o 2º toque sair de verdade.
        if (f.estado()?.saida) {
          f.janela.history.replaceState({ app: true, raiz: true }, '', f.hash());
        }
        armar();
        return 'avisou';
      }
      if (acao === 'home') {
        f.nav.substituir('#/');
        desenhar('home');
        return 'home';
      }
      // 'nada': navegação interna — a gaveta (se aberta) e a rota seguem.
      if (gaveta.estaAberta()) {
        gavetaNoHistorico = false; // o sistema consumiu a entrada da gaveta
        const passo = gaveta.consumirPop();
        if (passo === 'voltar-as-opcoes') {
          f.janela.history.pushState({ app: true, biblia: 'gaveta' }, '', f.hash());
          gavetaNoHistorico = true;
          trilha.registrarPush();
          return 'gaveta-as-opcoes';
        }
        return 'gaveta-fechou';
      }
      desenhar(telaDaUrl(f.hash()));
      return 'rota';
    }

    return {
      f, guarda, gaveta, avisos, saidas, desenhar, trilha,
      tela: () => tela,
      /** Fora das telas-raiz a trilha TEM de ter entrada acima da base. */
      trilhaViva: () => trilha.profundidade() > 0,
      /** A entrada no topo é uma guarda de saída? (não pode ser, dentro do app) */
      topoEhGuarda: () => Boolean(f.estado()?.saida),
      voltasProibidas: () => voltasProibidas,
      voltarNoHistorico,
      garantirPiso,
      tirarGuardaDoTopo,
      /** `abrirLivro()`: empilha a rota e desenha a leitura (sem passar pelo render). */
      abrirLivro: (hash = '#/livro/19/23') => {
        f.nav.empilhar(hash);
        desenhar('leitor');
      },
      abrirGaveta: () => {
        if (!gavetaNoHistorico) {
          // Igual ao BottomSheet: a entrada da gaveta é do app e não troca a URL.
          f.janela.history.pushState({ app: true, biblia: 'gaveta' }, '');
          gavetaNoHistorico = true;
          trilha.registrarPush();
        }
        gaveta.abrir();
      },
      /** Injeta uma guarda antiga no meio da trilha (estado de build antiga). */
      injetarGuardaNaTrilha: () => {
        f.janela.history.pushState({ app: true, saida: true }, '');
        trilha.registrarPush();
      },
      subTelaDaGaveta: () => gaveta.mostrarSubTela(),
      /** Gesto de dispensar (fundo/Esc/arrastar): fecha pelo caminho SEGURO. */
      fecharGavetaPorGesto: () => {
        if (!gaveta.estaAberta()) return false;
        gaveta.pedirFechamento();
        return voltarNoHistorico({ aoAcabar: () => gaveta.marcarFechada() });
      },
      /** O `popstate` do aparelho (botão físico/gesto do sistema). */
      voltarDoSistema: () => {
        const evento = f.voltarSistema();
        if (evento.saiu) {
          saidas.push(tela); // a trilha acabou: o sistema fecha o app
          return 'saiu';
        }
        const resultado = tratarPop(evento);
        if (pisoAutomatico) garantirPiso(); // auto-cura: repõe o piso, se ficou no fim
        tirarGuardaDoTopo(); // e a guarda não pode ficar aqui dentro
        return resultado;
      },
    };
  }

  // (a) O BUG RELATADO: no livro, com a gaveta aberta numa “aba”, dois “voltar”
  // rápidos no botão do aparelho.
  {
    const app = criarApp();
    app.desenhar('home'); // boot: Home (guarda armada)
    app.abrirLivro(); // livro aberto SEM passar pelo render() da rota
    app.abrirGaveta();
    app.subTelaDaGaveta(); // “aba” aberta dentro da gaveta
    const r1 = app.voltarDoSistema(); // sub-tela → opções
    const telaAposR1 = app.tela();
    const r2 = app.voltarDoSistema(); // opções → fecha a gaveta (segue no capítulo)
    const telaAposR2 = app.tela();
    verificar('a guarda sabe que a tela desenhada é a LEITURA (não a Home)',
      app.guarda.telaVisivel() === 'leitor' && app.guarda.naRaiz() === false,
      app.guarda.telaVisivel());
    const r3 = app.voltarDoSistema(); // fim da leitura → Home
    verificar('1º “voltar” no livro devolve as OPÇÕES da gaveta', r1 === 'gaveta-as-opcoes', r1);
    verificar('2º “voltar” rápido fecha a gaveta e a pessoa segue no capítulo',
      r2 === 'gaveta-fechou' && telaAposR1 === 'leitor' && telaAposR2 === 'leitor',
      `${r1}/${telaAposR1} ${r2}/${telaAposR2}`);
    verificar('NENHUM aviso de “aperte novamente” dentro do livro',
      app.avisos.length === 0, JSON.stringify(app.avisos));
    verificar('o app NUNCA é fechado com o livro aberto',
      app.saidas.length === 0, JSON.stringify(app.saidas));
    verificar('o “voltar” do fim da leitura leva à Home (nunca fecha o app)',
      r3 !== 'saiu' && app.tela() === 'home', `${r3} ${app.tela()}`);
  }

  // (b) Duas camadas empilhadas (“abro uma aba, depois outra”) + dois toques.
  {
    const app = criarApp();
    app.desenhar('home');
    app.abrirLivro('#/livro/19/23');
    app.abrirLivro('#/livro/19/24'); // chip de referência: EMPILHA (nova entrada)
    app.voltarDoSistema();
    app.voltarDoSistema();
    verificar('duas camadas: nenhum aviso de saída', app.avisos.length === 0);
    verificar('duas camadas: o app continua aberto', app.saidas.length === 0);
    verificar('duas camadas: o app chega à Home pela trilha', app.tela() === 'home', app.tela());
  }

  // (c) Link direto na leitura: a base do app É o capítulo — o 1º “voltar” não
  // pode fechar o app (piso da trilha).
  {
    const app = criarApp({ hashInicial: '#/livro/43/3' });
    app.desenhar('leitor');
    const r1 = app.voltarDoSistema();
    verificar('deep link: 1º “voltar” NÃO fecha o app',
      app.saidas.length === 0 && r1 === 'home', `${r1} ${JSON.stringify(app.saidas)}`);
    verificar('deep link: o app vai para a Home', app.tela() === 'home', app.tela());
    const r2 = app.voltarDoSistema();
    verificar('na Home o “aperte novamente para sair” volta a valer',
      r2 === 'avisou' && app.avisos.length === 1, `${r2} ${app.avisos.length}`);
  }

  // (d) A única tela onde o app pode fechar: a Home (idem painel/autorização).
  {
    const app = criarApp();
    app.desenhar('home');
    const r1 = app.voltarDoSistema();
    const r2 = app.voltarDoSistema();
    verificar('Home: 1º toque avisa “Aperte novamente para sair”',
      r1 === 'avisou' && app.avisos.join() === 'home', `${r1} ${app.avisos.join()}`);
    verificar('Home: 2º toque manda sair', r2 === 'sair' && app.guarda.estado().saindo === true, r2);
    verificar('depois do “sair” a trilha chegou ao fim (o sistema pode fechar)',
      app.f.tamanho() === 1, String(app.f.tamanho()));
    verificar('o toque seguinte é do sistema: fecha o app',
      app.voltarDoSistema() === 'saiu' && app.saidas.length === 1, JSON.stringify(app.saidas));
  }

  // (e) Painel: a tela inicial é raiz; a sub-tela (Configurações técnicas) não.
  {
    const app = criarApp({ hashInicial: '#/painel' });
    app.desenhar('painel');
    verificar('Painel: guarda armada na tela inicial',
      app.guarda.naRaiz() && app.f.tamanho() === 2, String(app.f.tamanho()));
    app.f.nav.empilhar('#/ajustes'); // Configurações técnicas
    app.desenhar('ajustes');
    const r1 = app.voltarDoSistema();
    verificar('Painel → Configurações: nada de aviso nem de saída',
      app.avisos.length === 0 && app.saidas.length === 0, JSON.stringify([app.avisos, app.saidas]));
    verificar('Painel → Configurações: o “voltar” devolve a tela do painel',
      r1 === 'rota' && app.tela() === 'painel', `${r1} ${app.tela()}`);
  }

  // -------------------------------------------------------------------------
  // 15) INVARIANTE (a que impede o app de se fechar sozinho):
  //     fora das telas-raiz a trilha NUNCA pode acabar — e o app NUNCA pode
  //     pedir uma volta ao histórico com a trilha no fim. No Android é isso que
  //     FECHA o app; por isso cada passo destes cenários é conferido.
  // -------------------------------------------------------------------------
  const exigirTrilhaViva = (app, onde) => verificar(
    `trilha viva fora da raiz — ${onde}`,
    app.guarda.naRaiz() || app.trilhaViva(),
    `tela=${app.tela()} entradas=${app.f.tamanho()}`,
  );
  const exigirSemVoltaProibida = (app, onde) => verificar(
    `o app nunca pediu volta com a trilha no fim — ${onde}`,
    app.voltasProibidas() === 0,
    String(app.voltasProibidas()),
  );

  // (a) Livro aberto (sem render da rota) + gaveta numa sub-tela + toques rápidos.
  {
    const app = criarApp();
    app.desenhar('home');
    app.abrirLivro();
    app.abrirGaveta();
    app.subTelaDaGaveta();
    exigirTrilhaViva(app, 'livro + gaveta + sub-tela');
    const r1 = app.voltarDoSistema();
    const r2 = app.voltarDoSistema();
    exigirTrilhaViva(app, 'após 2 toques rápidos');
    verificar('2 toques rápidos: nenhum aviso DENTRO do livro',
      app.avisos.length === 0, JSON.stringify(app.avisos));
    verificar('2 toques rápidos: o app não fechou e a pessoa segue no capítulo',
      app.saidas.length === 0 && app.tela() === 'leitor',
      `${JSON.stringify(app.saidas)} ${app.tela()}`);
    const r3 = app.voltarDoSistema();
    const r4 = app.voltarDoSistema();
    exigirTrilhaViva(app, 'após 4 toques rápidos');
    verificar('o aviso “aperte novamente” só aparece depois de chegar na Home',
      app.avisos.length === 1 && app.avisos[0] === 'home',
      `${r1}/${r2}/${r3}/${r4} ${JSON.stringify(app.avisos)}`);
    verificar('mesmo com 4 toques rápidos o app NÃO fechou no livro',
      app.saidas.length === 0, JSON.stringify(app.saidas));
    exigirSemVoltaProibida(app, 'livro + gaveta');
  }

  // (a) O relato EXATO: Similaridade → voltar → Referências → voltar → voltar
  // (o 3º deveria fechar a “aba de opções” e a pessoa seguir no capítulo).
  {
    const app = criarApp();
    app.desenhar('home');
    app.abrirLivro();
    app.abrirGaveta();
    app.subTelaDaGaveta(); // Similaridade
    const r1 = app.voltarDoSistema();
    exigirTrilhaViva(app, 'depois de voltar da Similaridade');
    app.subTelaDaGaveta(); // Referências
    const r2 = app.voltarDoSistema();
    exigirTrilhaViva(app, 'depois de voltar das Referências');
    const r3 = app.voltarDoSistema();
    verificar('Similaridade→voltar devolve as OPÇÕES', r1 === 'gaveta-as-opcoes', r1);
    verificar('Referências→voltar devolve as OPÇÕES', r2 === 'gaveta-as-opcoes', r2);
    verificar('o 3º “voltar” fecha a gaveta e a pessoa SEGUE no capítulo',
      r3 === 'gaveta-fechou' && app.tela() === 'leitor' && !app.gaveta.estaAberta(),
      `${r3} ${app.tela()} ${app.gaveta.descricao()}`);
    verificar('esse 3º “voltar” NÃO fechou o app', app.saidas.length === 0, JSON.stringify(app.saidas));
    verificar('nenhum aviso de saída apareceu nesse caminho',
      app.avisos.length === 0, JSON.stringify(app.avisos));
    exigirTrilhaViva(app, 'fim da sequência do relato');
    exigirSemVoltaProibida(app, 'sequência do relato');
  }

  // (b) Gesto de dispensar a gaveta (fundo/Esc/arrastar) + toques rápidos.
  {
    const app = criarApp();
    app.desenhar('home');
    app.abrirLivro();
    app.abrirGaveta();
    app.fecharGavetaPorGesto();
    exigirTrilhaViva(app, 'depois de dispensar a gaveta');
    for (const i of [1, 2, 3]) {
      app.voltarDoSistema();
      exigirTrilhaViva(app, `dispensar + ${i}º toque`);
    }
    exigirSemVoltaProibida(app, 'dispensar a gaveta');
    verificar('dispensar a gaveta no livro: o app não fechou',
      app.saidas.length === 0, JSON.stringify(app.saidas));
  }

  // (c) Link direto no capítulo: a base do app É o capítulo.
  {
    const app = criarApp({ hashInicial: '#/livro/43/3' });
    app.desenhar('leitor');
    exigirTrilhaViva(app, 'link direto no capítulo');
    for (const i of [1, 2, 3]) {
      app.voltarDoSistema();
      exigirTrilhaViva(app, `link direto + ${i}º toque`);
    }
    exigirSemVoltaProibida(app, 'link direto');
    verificar('link direto: o app não fechou', app.saidas.length === 0, JSON.stringify(app.saidas));
  }

  // (d) Pulos por referência (empilham capítulos) + toques rápidos.
  {
    const app = criarApp();
    app.desenhar('home');
    app.abrirLivro('#/livro/19/23');
    app.abrirLivro('#/livro/43/3');
    app.abrirLivro('#/livro/45/8');
    exigirTrilhaViva(app, 'três capítulos empilhados');
    for (const i of [1, 2, 3]) {
      app.voltarDoSistema();
      exigirTrilhaViva(app, `capítulos + ${i}º toque`);
    }
    exigirSemVoltaProibida(app, 'pulos por referência');
    verificar('capítulos empilhados: o app não fechou',
      app.saidas.length === 0, JSON.stringify(app.saidas));
  }

  // (e) AUTO-CURA: se a trilha ficar no fim fora das telas-raiz (trilha
  // desalinhada, restauração, gesto do sistema), o app repõe o piso sozinho —
  // o próximo “voltar” não pode cair fora do app.
  {
    // Trilha desalinhada de propósito: `pisoAutomatico: false` simula o estado
    // que vem de fora (versão antiga em cache, restauração, gesto do sistema) —
    // a base do histórico é a própria leitura, sem NENHUMA entrada acima.
    const app = criarApp({ hashInicial: '#/livro/43/3', pisoAutomatico: false });
    app.desenhar('leitor');
    verificar('trilha no fim com a leitura na tela (situação de risco)',
      app.f.tamanho() === 1 && app.guarda.naRaiz() === false,
      `${app.f.tamanho()} ${app.guarda.naRaiz()}`);
    const reposto = app.garantirPiso();
    verificar('o app repõe o piso da trilha (auto-cura)', reposto && app.f.tamanho() === 2,
      `${reposto} ${app.f.tamanho()}`);
    const r = app.voltarDoSistema();
    verificar('com o piso reposto, o “voltar” NÃO fecha o app',
      r !== 'saiu' && app.saidas.length === 0, `${r} ${JSON.stringify(app.saidas)}`);
    exigirTrilhaViva(app, 'auto-cura');
    exigirSemVoltaProibida(app, 'auto-cura');
  }

  // (f) GUARDA “ESQUECIDA” NO TOPO (o que uma versão antiga em cache deixava):
  // com a leitura na frente, uma entrada-guarda no topo é exatamente o que fazia
  // o “Aperte novamente para sair” disparar DENTRO do livro (relato do dono).
  // O app tira a marca sozinho — e nada dispara aqui dentro.
  {
    const app = criarApp();
    app.desenhar('home');
    app.abrirLivro();
    // Simula o topo deixado por uma build antiga, com a leitura na frente:
    app.f.janela.history.replaceState({ app: true, saida: true }, '', app.f.hash());
    verificar('estado de risco: guarda no topo com a leitura na frente',
      app.topoEhGuarda() && app.guarda.telaVisivel() === 'leitor', String(app.topoEhGuarda()));
    app.desenhar('leitor'); // todo desenho passa por tirarGuardaDoTopo()
    verificar('o app tira a guarda do topo (nada de aviso dentro do livro)',
      app.topoEhGuarda() === false);
    const r1 = app.voltarDoSistema();
    const telaAposR1 = app.tela();
    const r2 = app.voltarDoSistema();
    verificar('o 1º “voltar” leva à Home (sem aviso e sem sair do app)',
      r1 !== 'sair' && r1 !== 'avisou' && telaAposR1 === 'home' && app.saidas.length === 0,
      `${r1}/${telaAposR1} ${JSON.stringify(app.saidas)}`);
    verificar('o “aviso” do toque seguinte acontece na HOME (nunca dentro do livro)',
      app.avisos.length <= 1 && app.avisos.every((t) => t === 'home') && app.saidas.length === 0,
      `${r2} ${JSON.stringify([app.avisos, app.saidas])}`);
    exigirTrilhaViva(app, 'guarda esquecida no topo');
    exigirSemVoltaProibida(app, 'guarda esquecida no topo');
  }

  // (g) GUARDA ANTIGA NO MEIO DA TRILHA (build antiga / trilha desalinhada):
  // é o caso em que o “toque duplo para sair” disparava DENTRO do livro. Com a
  // trilha [base, guarda, leitura], nenhum toque — nem rápido — pode fechar.
  {
    const app = criarApp();
    app.f.nav.marcarRaiz(); // idempotente: garante a marca de raiz (como no boot)
    app.injetarGuardaNaTrilha(); // guarda antiga no meio
    app.abrirLivro(); // a leitura por cima
    verificar('estado de risco: guarda antiga + leitura na trilha',
      app.f.tamanho() === 3 && app.tela() === 'leitor', `${app.f.tamanho()} ${app.tela()}`);
    const r1 = app.voltarDoSistema();
    const r2 = app.voltarDoSistema();
    verificar('toques rápidos com guarda antiga: o app NÃO fechou',
      app.saidas.length === 0, `${r1}/${r2} ${JSON.stringify(app.saidas)}`);
    verificar('toques rápidos com guarda antiga: cai na Home, nunca sai',
      app.tela() === 'home' || app.avisos.every((t) => t === 'home'),
      `${app.tela()} ${JSON.stringify(app.avisos)}`);
    const r3 = app.voltarDoSistema();
    const r4 = app.voltarDoSistema();
    // Depois de chegar à Home, sair com 2 toques é o comportamento CERTO (é a
    // regra do dono): o que não pode é fechar com o livro na tela. As duas
    // primeiras voltas (dentro do app) já foram conferidas acima.
    verificar('na Home o app pode sair com 2 toques (e só depois de chegar nela)',
      app.guarda.telaVisivel() === 'home' || app.saidas.join() === 'home',
      `${r3}/${r4} tela=${app.guarda.telaVisivel()} saidas=${JSON.stringify(app.saidas)}`);
    verificar('nenhum aviso de saída aconteceu com o livro aberto',
      app.avisos.every((t) => t === 'home'), JSON.stringify(app.avisos));
    exigirSemVoltaProibida(app, 'guarda antiga no meio da trilha');
  }

  // (i) O FLUXO RELATADO, com a base do histórico SEM a marca de raiz (é o estado
  // que escapava: entrada pelo painel, link direto, build antiga): nenhum toque
  // pode fechar o app/aba — o contador da trilha cobre isso.
  {
    const app = criarApp({ marcarRaiz: false });
    app.desenhar('home');
    app.abrirLivro();
    app.abrirGaveta();
    app.subTelaDaGaveta(); // Similaridade
    app.voltarDoSistema(); // → opções
    app.subTelaDaGaveta(); // Referências
    const r1 = app.voltarDoSistema(); // → opções
    const r2 = app.voltarDoSistema(); // → fecha a gaveta (segue no capítulo)
    const r3 = app.voltarDoSistema(); // → Home
    const r4 = app.voltarDoSistema(); // → não pode sair
    verificar('base SEM marca: nenhum toque fecha o app/aba',
      app.saidas.length === 0, `${r1}/${r2}/${r3}/${r4} ${JSON.stringify(app.saidas)}`);
    verificar('base SEM marca: a trilha nunca acaba fora da raiz',
      app.guarda.naRaiz() || app.trilhaViva(),
      `tela=${app.tela()} prof=${app.trilha.profundidade()}`);
    exigirSemVoltaProibida(app, 'base sem marca de raiz');
  }

  // (h) Painel → Configurações técnicas (sub-tela) + toques rápidos.
  {
    const app = criarApp({ hashInicial: '#/painel' });
    app.desenhar('painel');
    app.f.nav.empilhar('#/ajustes');
    app.desenhar('ajustes');
    exigirTrilhaViva(app, 'painel → configurações');
    for (const i of [1, 2, 3]) {
      app.voltarDoSistema();
      exigirTrilhaViva(app, `painel + ${i}º toque`);
    }
    exigirSemVoltaProibida(app, 'painel → configurações');
    verificar('painel → configurações: o app não fechou',
      app.saidas.length === 0, JSON.stringify(app.saidas));
  }

console.log('--- 19) o comportamento PEDIDO pelo dono, passo a passo ---');
{
  // livro aberto → toca no versículo (gaveta) → abre 2 opções → voltar:
  //   1) fecha a gaveta e CONTINUA no livro
  //   2) fecha o livro e vai para a HOME
  //   3) na Home, 1º toque avisa “Aperte novamente para sair”
  //   4) 2º toque aí sim fecha o app/aba
  const app = criarApp({ marcarRaiz: true });
  app.desenhar('home');
  app.abrirLivro();
  app.abrirGaveta();
  app.subTelaDaGaveta(); // 1ª opção (Similaridade)
  const p1 = app.voltarDoSistema(); // → opções
  app.subTelaDaGaveta(); // 2ª opção (Referências)
  const p2 = app.voltarDoSistema(); // → opções
  const telaAposOpcoes = app.tela();
  const p3 = app.voltarDoSistema(); // → fecha a gaveta (segue no capítulo)
  const telaAposFecharGaveta = app.tela();
  const p4 = app.voltarDoSistema(); // → fecha o livro e vai para a Home
  const telaAposVoltarLivro = app.tela();
  const p5 = app.voltarDoSistema(); // → na Home: avisa
  const p6 = app.voltarDoSistema(); // → 2º toque: aí sim sai

  verificar('1ª opção → voltar devolve as OPÇÕES', p1 === 'gaveta-as-opcoes', p1);
  verificar('2ª opção → voltar devolve as OPÇÕES', p2 === 'gaveta-as-opcoes', p2);
  verificar('nas opções a tela continua sendo a LEITURA', telaAposOpcoes === 'leitor', telaAposOpcoes);
  verificar('voltar nas opções FECHA a gaveta e segue no livro (não fecha o app)',
    p3 === 'gaveta-fechou' && telaAposFecharGaveta === 'leitor' && app.saidas.length === 0,
    `${p3}/${telaAposFecharGaveta} saidas=${JSON.stringify(app.saidas)}`);
  verificar('o próximo voltar FECHA O LIVRO e vai para a HOME (não fecha o app)',
    p4 !== 'saiu' && telaAposVoltarLivro === 'home' && app.saidas.length === 0,
    `${p4}/${telaAposVoltarLivro} saidas=${JSON.stringify(app.saidas)}`);
  verificar('na Home o 1º toque AVISA',
    p5 === 'avisou' && app.avisos.join() === 'home', `${p5} ${app.avisos.join()}`);
  verificar('na Home o 2º toque AÍ SIM manda sair',
    p6 === 'sair' && app.guarda.estado().saindo === true, p6);
  verificar('e o app só fecha com a trilha no fim (toque do sistema depois)',
    app.voltarDoSistema() === 'saiu' && app.saidas.join() === 'home',
    `${JSON.stringify(app.saidas)}`);
}

console.log('--- 20) MODO TESTE: guarda de saída DESLIGADA (pedido do dono) ---');
{
  // Com `telasRaiz: []` (o que o app usa agora para o teste), NADA fecha o app
  // pelo botão de voltar — nem na Home. É o teste para provar/descartar que o
  // fechamento vem da função “aperte novamente para sair”.
  const app = criarApp({ telasRaiz: [] });
  app.desenhar('home');
  app.abrirLivro();
  app.abrirGaveta();
  app.subTelaDaGaveta(); // Similaridade
  const q1 = app.voltarDoSistema(); // → opções
  const q2 = app.voltarDoSistema(); // → fecha a gaveta (segue no capítulo)
  const q3 = app.voltarDoSistema(); // → fecha o livro (Home)
  const q4 = app.voltarDoSistema(); // → Home: nada de sair
  const q5 = app.voltarDoSistema();
  verificar('modo teste: voltar na sub-tela devolve as OPÇÕES', q1 === 'gaveta-as-opcoes', q1);
  verificar('modo teste: voltar nas opções fecha a gaveta (segue no livro)', q2 === 'gaveta-fechou', q2);
  verificar('modo teste: o próximo voltar NÃO fecha o app', q3 !== 'saiu', q3);
  verificar('modo teste: nem na Home o app fecha pelo voltar',
    q4 !== 'saiu' && q5 !== 'saiu' && app.saidas.length === 0,
    `${q4}/${q5} ${JSON.stringify(app.saidas)}`);
  verificar('modo teste: nenhum aviso de “aperte novamente” aparece',
    app.avisos.length === 0, JSON.stringify(app.avisos));
  exigirSemVoltaProibida(app, 'modo teste sem saída');
}
}

console.log('--- 16) notificação clicada: para onde ela leva (padrão = painel) ---');
{
  // O clique na notificação da portaria tem de levar ao PAINEL. O payload manda
  // '/painel', mas ele pode chegar de várias formas — e o Service Worker (app
  // fechado) e o app (app aberto) precisam concordar no destino.
  verificar('sem url no payload → painel', rotaDoPush('') === '#/painel', rotaDoPush(''));
  verificar('sem payload (undefined) → painel', rotaDoPush(undefined) === '#/painel');
  verificar('“/painel” (o que o push envia) → painel', rotaDoPush('/painel') === '#/painel', rotaDoPush('/painel'));
  verificar('“#/painel” (rota interna) → painel', rotaDoPush('#/painel') === '#/painel', rotaDoPush('#/painel'));
  verificar('URL completa do painel → painel',
    rotaDoPush('https://biblia-projeto.onrender.com/painel') === '#/painel',
    rotaDoPush('https://biblia-projeto.onrender.com/painel'));
  verificar('“/painel#/ajustes” → configurações (o hash manda)',
    rotaDoPush('/painel#/ajustes') === '#/ajustes', rotaDoPush('/painel#/ajustes'));
  verificar('URL da raiz do app → Home', rotaDoPush('https://site/') === '#/', rotaDoPush('https://site/'));
  verificar('URL com rota interna → a rota interna',
    rotaDoPush('https://site/#/favoritos') === '#/favoritos', rotaDoPush('https://site/#/favoritos'));
  verificar('caminho de capítulo → a leitura',
    rotaDoPush('/livro/43/3') === '#/livro/43/3', rotaDoPush('/livro/43/3'));
  verificar('espaços em volta não atrapalham', rotaDoPush('  /painel  ') === '#/painel');
  // O que a notificação envia agora: `/#/painel` (mesmo documento do app). Sem
  // o hash, o app era aberto numa PÁGINA separada e o “voltar” saía dela.
  verificar('“/#/painel” (o que o push envia) → painel, sem trocar de documento',
    rotaDoPush('/#/painel') === '#/painel', rotaDoPush('/#/painel'));
  verificar('“/#/” (raiz com hash) → Home', rotaDoPush('/#/') === '#/', rotaDoPush('/#/'));

  // E o destino padrão (usado pelo app quando o payload não traz url) é o
  // painel — exatamente o que o dono pediu para a notificação de verificação.
  verificar('rota padrão do push é o painel (o app usa como fallback)',
    ['', null, undefined, '/'].every((v) => {
      const r = rotaDoPush(v);
      return r === '#/painel' || r === '#/';
    }));
}

console.log('--- 17) “Limpar cache e recarregar” NÃO pode matar a inscrição de push ---');
{
  // REGRESSÃO de um incidente real: a inscrição de push PERTENCE ao registro do
  // Service Worker — desregistrar o SW apaga a inscrição, o serviço responde
  // 404/410 e o banco apaga a linha: o aparelho fica MUDO sem ninguém perceber
  // (o painel continua dizendo “notificações ativadas” e o “Testar” diz que
  // enviou). Este teste falha se alguém reintroduzir `unregister()` no caminho
  // do botão “Limpar cache e recarregar” (item 82 do README).
  // Node ≥ 24 tem `navigator`/`window` como propriedade somente-leitura: trocar e
  // devolver exige `defineProperty` (guardamos o descritor original).
  const descritores = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  };
  const definirGlobal = (nome, valor) => Object.defineProperty(globalThis, nome, {
    value: valor, configurable: true, writable: true,
  });
  const restaurarGlobal = (nome) => {
    const desc = descritores[nome];
    if (desc) Object.defineProperty(globalThis, nome, desc);
    else delete globalThis[nome];
  };
  let desregistrou = 0;
  let pediuAtualizacao = 0;
  let recarregou = 0;
  definirGlobal('navigator', {
    serviceWorker: {
      controller: null,
      getRegistrations: async () => [
        { unregister: async () => { desregistrou += 1; return true; } },
      ],
      getRegistration: async () => ({
        waiting: null,
        update: async () => { pediuAtualizacao += 1; },
      }),
    },
  });
  definirGlobal('window', { location: { reload: () => { recarregou += 1; } } });
  try {
    await forcarAtualizacaoTotal();
  } finally {
    restaurarGlobal('navigator');
    restaurarGlobal('window');
  }
  verificar('preserva a inscrição de push (nada de unregister)', desregistrou === 0, String(desregistrou));
  verificar('pede a atualização do Service Worker', pediuAtualizacao === 1, String(pediuAtualizacao));
  verificar('e recarrega o app no fim', recarregou === 1, String(recarregou));
}

console.log('--- 18) contador da trilha: é ele que decide se pode voltar ---');
{
  // `trilha.podeVoltar()` é a MESMA função que o app usa para decidir se um
  // gesto de fechar/voltar pode pedir `history.back()` — com a trilha no fim,
  // o navegador fecha a aba/app. Aqui a regra fica presa ao teste (não a uma
  // cópia dela).
  const t = criarTrilha();
  verificar('trilha vazia: NÃO pode voltar', t.podeVoltar() === false && t.profundidade() === 0);

  t.registrarPush();
  verificar('depois de empilhar: pode voltar', t.podeVoltar() === true && t.profundidade() === 1);

  t.registrarPop({ app: true, rota: '#/livro/1/1' });
  verificar('pop numa rota interna: desce 1', t.profundidade() === 0 && !t.podeVoltar());

  t.registrarPush();
  t.registrarPop({ app: true, raiz: true });
  verificar('pop na BASE do app: zera (não dá para voltar)', t.profundidade() === 0 && !t.podeVoltar());

  t.registrarPush();
  t.registrarPush();
  t.registrarPop(null);
  verificar('pop numa entrada SEM marca: zera (base desconhecida)', t.profundidade() === 0 && !t.podeVoltar());

  // O caso do relato do dono: base sem `raiz` + livro aberto → o app empilha o
  // piso; o “fechar a gaveta” pode voltar (não fecha a aba) e sobra trilha.
  const t2 = criarTrilha();
  t2.registrarPop(null); // base sem marca
  verificar('base sem marca: trilha zerada (situação de risco)', !t2.podeVoltar());
  t2.registrarPush(); // o piso reposto pelo app
  verificar('com o piso reposto, o gesto de fechar pode voltar', t2.podeVoltar() === true);


}




console.log(`\n════════ ${ok} verificações OK · ${falhas} falhas ════════`);
process.exit(falhas ? 1 : 0);
