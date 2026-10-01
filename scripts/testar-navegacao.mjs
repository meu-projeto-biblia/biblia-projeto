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
        pilha.push({ state, hash: url });
        indice += 1;
      },
      replaceState(state, _titulo, url) {
        pilha[indice] = { state, hash: url };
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
  // Simula a ligação do main.js: 'armar', 'avisar' e 'sair' re-armam a guarda
  // (o main.js empurra uma nova entrada depois de cada um desses casos).
  // Recebe os MESMOS argumentos do módulo: { state, telaAntes }.
  const armar = () => g.sincronizar().acao === 'armar';
  const pop = ({ state, telaAntes }) => {
    const acao = g.aoPop({ state, telaAntes });
    if (acao !== 'nada') armar();
    return acao;
  };

  // Home: arma a guarda no render.
  g.definirTela('home');
  verificar('na Home a guarda é armada', armar());
  verificar('re-render na Home não duplica a guarda', g.sincronizar().acao === 'nada');

  // Dentro do app: NUNCA conta para sair (nem com gaveta aberta, nem rápido).
  g.definirTela('leitor');
  verificar('sair da tela-raiz desarma a guarda',
    g.sincronizar().acao === 'nada' && g.estado().armada === false, JSON.stringify(g.estado()));
  verificar('voltar DENTRO do app não conta para sair',
    pop({ state: { app: true, rota: '#/livro/19/23' }, telaAntes: 'leitor' }) === 'nada');
  verificar('... nem vários toques rápidos seguidos',
    [1, 2, 3, 4].every(
      () => pop({ state: { app: true, rota: '#/livro/19/24' }, telaAntes: 'leitor' }) === 'nada',
    ));

  // Voltou para a Home: a regra do “aperte novamente” volta a valer.
  g.definirTela('home');
  verificar('voltar para a Home arma a guarda de novo', armar());
  verificar('1º toque na Home apenas avisa',
    pop({ state: { app: true, raiz: true }, telaAntes: 'home' }) === 'avisar');
  verificar('2º toque em até 2 s manda sair',
    pop({ state: { app: true, raiz: true }, telaAntes: 'home' }) === 'sair');
  verificar('depois do “sair”, o próximo toque só avisa (não sai direto)',
    pop({ state: { app: true, raiz: true }, telaAntes: 'home' }) === 'avisar');

  // Painel (tela independente) e autorização também são raízes.
  g.definirTela('painel');
  verificar('Painel é tela-raiz', g.naRaiz() && armar());
  g.definirTela('gate');
  verificar('tela de autorização é tela-raiz', g.naRaiz() && armar());
  g.definirTela('favoritos');
  verificar('Favoritos (e leitura/ajustes) NÃO são raiz', g.naRaiz() === false);
  verificar('em Favoritos o voltar é navegação interna',
    pop({ state: { app: true, rota: '#/favoritos' }, telaAntes: 'favoritos' }) === 'nada');

  // Guarda antiga no meio do caminho: re-arma e NÃO conta como toque de saída.
  g.definirTela('home');
  armar();
  const acaoGuardaAntiga = pop({ state: { app: true, saida: true }, telaAntes: 'home' });
  verificar('guarda antiga no caminho → re-arma (não sai)',
    acaoGuardaAntiga === 'armar', String(acaoGuardaAntiga));
  const acaoDepoisDaAntiga = pop({ state: { app: true, raiz: true }, telaAntes: 'home' });
  verificar('... e o toque seguinte na Home volta a avisar',
    acaoDepoisDaAntiga === 'avisar', String(acaoDepoisDaAntiga));
}

console.log(`\n════════ ${ok} verificações OK · ${falhas} falhas ════════`);
process.exit(falhas ? 1 : 0);
