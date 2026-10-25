/**
 * ============================================================================
 *  CodigoAcesso.js — janela “Ver código / Inserir um código existente”
 *
 *  Abre pelo ícone de chave no cabeçalho (fora da leitura) e também pela tela
 *  da portaria, quando a pessoa chegou em outro aparelho/aba anônima e tem um
 *  código antigo para recuperar o perfil.
 *
 *  Não é uma tela: é uma janela sobre a tela atual. Sucesso recarrega o app,
 *  porque o user_id/favoritos/Palavras/progresso mudam de dono de uma vez.
 * ============================================================================
 */
import { el, limpar, toast } from '../utils/dom.js';
import { copiarTexto } from '../utils/clipboard.js';
import {
  normalizarCodigoAcesso,
  formatarCodigoAcesso,
} from '../utils/device.js';
import {
  garantirCodigoAcesso,
  usarCodigoAcesso,
  mensagemDoCodigo,
} from '../services/codigoAcesso.js';
import {
  estadoAviso,
  ativarAviso,
  desativarAviso,
} from '../services/avisos.js';

let janelaAberta = null;

/**
 * @param {{ modo?: 'completo'|'entrar', onEntrou?: Function }} opcoes
 *   modo='entrar' esconde a parte “seu código” (usado na portaria, onde o
 *   aparelho ainda não está liberado para gerar código).
 */
export function abrirCodigoAcesso({ modo = 'completo', onEntrou } = {}) {
  janelaAberta?.fechar?.();

  const focoAnterior = document.activeElement;
  const anteriorOverflow = document.documentElement.style.overflow;
  const titulo = modo === 'entrar' ? 'Entrar com código' : 'Código de acesso';

  const areaSeuCodigo = el('div', { class: 'codigo-secao' });
  const conteudo = el('div', { class: 'codigo-corpo' });

  const botaoFechar = el('button', {
    class: 'icon-btn codigo-fechar',
    type: 'button',
    title: 'Fechar',
    'aria-label': 'Fechar',
    html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>',
    onclick: () => fechar(),
  });

  const painel = el('section', {
    class: 'codigo-painel',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'codigo-titulo',
  },
    el('header', { class: 'codigo-topo' },
      el('h2', { class: 'codigo-titulo', id: 'codigo-titulo' }, titulo),
      botaoFechar,
    ),
    conteudo,
  );

  const fundo = el('div', {
    class: 'codigo-fundo',
    onpointerdown: (evento) => {
      if (evento.target === fundo) fechar();
    },
  }, painel);

  const aoTeclar = (evento) => {
    if (evento.key === 'Escape') {
      evento.preventDefault();
      fechar();
    }
  };

  function fechar() {
    if (!fundo.isConnected) return;
    document.removeEventListener('keydown', aoTeclar);
    document.documentElement.style.overflow = anteriorOverflow;
    fundo.remove();
    janelaAberta = null;
    try {
      focoAnterior?.focus?.({ preventScroll: true });
    } catch {
      /* foco antigo sumiu — segue */
    }
  }

  document.documentElement.style.overflow = 'hidden';
  document.addEventListener('keydown', aoTeclar);
  document.body.append(fundo);
  janelaAberta = { fechar };

  // -------------------------------------------------------------------------
  // Seu código atual (somente no modo completo)
  // -------------------------------------------------------------------------
  function mostrarCarregando() {
    limpar(areaSeuCodigo).append(
      el('p', { class: 'codigo-rotulo' }, 'Seu código'),
      el('p', { class: 'codigo-ajuda' }, 'Preparando o código deste aparelho…'),
    );
  }

  async function carregarAviso(container, codigo) {
    const estado = await estadoAviso(codigo).catch(() => ({
      ativo: false,
      disponivel: true,
      motivo: 'rede',
    }));
    if (!container.isConnected) return;

    const ativo = Boolean(estado?.ativo);
    const indisponivel = estado?.disponivel === false;
    const motivo = estado?.motivo || '';
    let detalhe = ativo
      ? 'Você receberá uma notificação antes de apagarmos este perfil por inatividade.'
      : 'Ative para receber uma notificação antes de apagarmos este perfil após 3 meses sem acesso.';

    if (motivo === 'sem_suporte') {
      detalhe = 'Este navegador não suporta notificações. No iPhone, instale o app na tela inicial para poder ativar.';
    } else if (motivo === 'sem_supabase' || motivo === 'sem_migracao') {
      detalhe = 'O aviso por notificação ainda não está disponível neste servidor.';
    } else if (motivo === 'offline') {
      detalhe = 'Sem conexão agora. O aviso volta a aparecer quando você estiver online.';
    } else if (motivo === 'rede') {
      detalhe = 'Não foi possível consultar o aviso agora. Tente novamente em instantes.';
    }

    const botao = el('button', {
      class: 'btn btn--outline btn--small',
      type: 'button',
      disabled: indisponivel || motivo === 'offline' || motivo === 'rede',
    }, ativo ? '🔕 Desativar aviso' : '🔔 Avisar antes de apagar');

    botao.addEventListener('click', async () => {
      if (botao.disabled) return;
      botao.disabled = true;
      botao.textContent = ativo ? 'Desativando…' : 'Ativando…';
      try {
        if (ativo) {
          await desativarAviso(codigo);
          toast('Aviso desligado neste aparelho.', 'info', 3200);
        } else {
          await ativarAviso(codigo);
          toast('Aviso ativado — você será avisado antes da limpeza.', 'ok', 4200);
        }
        await carregarAviso(container, codigo);
      } catch (erro) {
        toast(erro?.message || 'Não foi possível alterar o aviso agora.', 'erro', 5200);
        botao.disabled = false;
        botao.textContent = ativo ? '🔕 Desativar aviso' : '🔔 Avisar antes de apagar';
      }
    });

    limpar(container).append(
      el('p', { class: 'codigo-rotulo' }, 'Aviso antes da limpeza'),
      el('p', { class: 'codigo-ajuda' }, detalhe),
      el('div', { class: 'codigo-acoes' }, botao),
    );
  }

  function mostrarCodigo(registro) {
    const codigo = registro?.codigo || '';
    const valor = el('p', { class: 'codigo-valor', 'aria-label': `Código ${codigo}` }, codigo);
    const botaoCopiar = el('button', {
      class: 'btn btn--outline codigo-copiar',
      type: 'button',
      onclick: async () => {
        const copiou = await copiarTexto(codigo);
        botaoCopiar.textContent = copiou ? 'Copiado ✓' : 'Selecione o código';
        setTimeout(() => {
          if (botaoCopiar.isConnected) botaoCopiar.textContent = 'Copiar';
        }, 2000);
      },
    }, 'Copiar');
    const areaAviso = el('div', { class: 'codigo-secao codigo-secao--aviso' });

    limpar(areaSeuCodigo).append(
      el('p', { class: 'codigo-rotulo' }, 'Seu código'),
      el('div', { class: 'codigo-atual' }, valor),
      el('div', { class: 'codigo-acoes' }, botaoCopiar),
      el('p', { class: 'codigo-ajuda' },
        'Guarde este código. Com ele você recupera seu progresso em outro aparelho ou depois de limpar os dados do navegador.'),
      el('p', { class: 'codigo-aviso' },
        'Seu código é único e não muda. Se você ficar 3 meses sem acessar o app, '
        + 'o código, o progresso, os favoritos e as Palavras deste perfil serão apagados '
        + 'para liberar espaço. Ative o aviso abaixo para ser avisado antes.'),
      areaAviso,
    );
    carregarAviso(areaAviso, codigo).catch(() => null);
  }

  function mostrarFalhaCodigo(resultado) {
    const motivo = resultado?.motivo || 'erro';
    const mensagem = mensagemDoCodigo(motivo);
    if (motivo === 'codigo_existente') {
      limpar(areaSeuCodigo).append(
        el('p', { class: 'codigo-rotulo' }, 'Seu código'),
        el('p', { class: 'codigo-erro' }, mensagem),
        el('p', { class: 'codigo-ajuda' },
          'Digite o código que você guardou no campo abaixo para recuperar este perfil.'),
      );
      return;
    }
    const tentar = el('button', {
      class: 'btn btn--outline',
      type: 'button',
      onclick: () => carregarCodigo(),
    }, 'Tentar novamente');
    limpar(areaSeuCodigo).append(
      el('p', { class: 'codigo-rotulo' }, 'Seu código'),
      el('p', { class: 'codigo-erro' }, mensagem),
      el('div', { class: 'codigo-acoes' }, tentar),
    );
  }

  async function carregarCodigo() {
    mostrarCarregando();
    const resultado = await garantirCodigoAcesso().catch((erro) => ({
      ok: false,
      motivo: 'rede',
      mensagem: erro?.message,
    }));
    if (!fundo.isConnected) return;
    if (resultado?.ok && resultado.codigo) mostrarCodigo(resultado);
    else mostrarFalhaCodigo(resultado);
  }

  // -------------------------------------------------------------------------
  // Entrar com um código existente
  // -------------------------------------------------------------------------
  const campo = el('input', {
    class: 'codigo-campo',
    type: 'text',
    inputmode: 'text',
    autocapitalize: 'characters',
    autocomplete: 'one-time-code',
    spellcheck: 'false',
    maxlength: '11',
    placeholder: 'XXXXX-XXXXX',
    'aria-label': 'Código existente',
  });
  const erroEntrada = el('p', { class: 'codigo-erro', role: 'alert' });
  const botaoEntrar = el('button', {
    class: 'btn btn--filled btn--full',
    type: 'submit',
    disabled: true,
  }, 'Entrar com este código');

  const atualizarBotao = () => {
    botaoEntrar.disabled = normalizarCodigoAcesso(campo.value).length !== 10;
  };

  campo.addEventListener('input', () => {
    const limpo = normalizarCodigoAcesso(campo.value);
    campo.value = formatarCodigoAcesso(limpo);
    erroEntrada.textContent = '';
    atualizarBotao();
  });

  const formulario = el('form', {
    class: 'codigo-form',
    onsubmit: async (evento) => {
      evento.preventDefault();
      const codigo = normalizarCodigoAcesso(campo.value);
      if (codigo.length !== 10) {
        erroEntrada.textContent = 'Digite os 10 caracteres do código.';
        return;
      }

      erroEntrada.textContent = '';
      botaoEntrar.disabled = true;
      campo.disabled = true;
      botaoEntrar.textContent = 'Verificando…';

      const resultado = await usarCodigoAcesso(codigo).catch((erro) => ({
        ok: false,
        motivo: 'rede',
        mensagem: erro?.message,
      }));

      if (!fundo.isConnected) return;
      if (!resultado?.ok) {
        erroEntrada.textContent = mensagemDoCodigo(resultado?.motivo);
        campo.disabled = false;
        botaoEntrar.textContent = 'Entrar com este código';
        atualizarBotao();
        campo.focus();
        return;
      }

      fechar();
      toast('Código aplicado — recuperando seu progresso…', 'ok', 2600);
      if (typeof onEntrou === 'function') onEntrou(resultado);
      else setTimeout(() => window.location.reload(), 450);
    },
  },
    el('label', { class: 'codigo-label', for: 'codigo-entrada' }, 'Já tem um código?'),
    campo,
    el('p', { class: 'codigo-ajuda' },
      'Ao entrar, este aparelho passa a usar o progresso, os favoritos e as Palavras daquele código.'),
    erroEntrada,
    botaoEntrar,
  );
  campo.id = 'codigo-entrada';

  if (modo === 'completo') {
    conteudo.append(areaSeuCodigo, el('div', { class: 'codigo-separador' }, el('span', {}, 'ou')), formulario);
    carregarCodigo();
  } else {
    const introducao = el('p', { class: 'codigo-intro' },
      'Digite o código que você guardou para recuperar seu progresso neste aparelho.');
    conteudo.append(introducao, formulario);
  }

  setTimeout(() => {
    if (modo === 'entrar') campo.focus({ preventScroll: true });
    else botaoFechar.focus({ preventScroll: true });
  }, 30);

  return { fechar };
}
