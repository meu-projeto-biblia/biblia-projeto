/**
 * ============================================================================
 *  Painel.js — painel do dono (rota #/painel), protegido por usuário + senha
 *
 *  • Fila de aparelhos: IP · modelo (ex.: “Pixel 7”) · quando pediu · últimos
 *    acessos — com ✅ liberar, ⛔ bloquear e ⏳ voltar para pendente.
 *  • Notificações: canal ntfy (gratuito) + teste; a lista “Aparelhos do dono”
 *    mostra onde o painel já foi aberto e permite marcar quem está recebendo.
 *  • Só este aparelho guarda a senha (LocalStorage); quem não tem a senha não
 *    enxerga nada (as RPCs validam o hash no Supabase).
 *  • Também dá acesso às CONFIGURAÇÕES técnicas (Ajustes), que ficam
 *    escondidas para os demais usuários.
 * ============================================================================
 */
import { el, limpar, toast, formatarData } from '../utils/dom.js';
import {
  temPainelLocal,
  entrarNoPainel,
  sairDoPainel,
  painelListar,
  painelDefinir,
  painelResumo,
  painelExcluir,
  painelLimpar,
  painelNotificacoes,
  painelTestar,
  registrarPainelDono,
  painelDonos,
  painelMarcarDono,
} from '../services/gate.js';

const ROTULO = {
  pendente: '⏳ pendente',
  permitido: '✅ liberado',
  bloqueado: '⛔ bloqueado',
};

export function renderPainel(container, { onConfiguracoes, onSair, aoAtualizar } = {}) {
  let timer = null;
  const destruir = () => clearInterval(timer);

  // ---------------------------------------------------------------- login ---
  if (!temPainelLocal()) {
    const usuario = el('input', {
      type: 'text',
      value: 'admin',
      placeholder: 'Usuário',
      'aria-label': 'Usuário',
      autocomplete: 'off',
      autocapitalize: 'none',
      spellcheck: 'false',
    });
    const campo = el('input', {
      type: 'password',
      placeholder: 'Senha do painel',
      'aria-label': 'Senha do painel',
      autocomplete: 'off',
    });
    const erro = el('p', { class: 'campo__ajuda' });
    const botao = el('button', { class: 'btn btn--filled btn--full', type: 'button' }, 'Entrar');
    const tentar = async () => {
      botao.disabled = true;
      botao.textContent = 'Entrando…';
      try {
        const ok = await entrarNoPainel(usuario.value.trim(), campo.value.trim());
        if (ok) {
          toast('Painel liberado neste aparelho', 'ok');
          aoAtualizar?.();
          return;
        }
        limpar(erro).append('Usuário ou senha incorretos.');
        erro.style.color = 'var(--md-error)';
      } catch (falha) {
        limpar(erro).append(`Falha ao validar: ${falha?.message || falha}`);
        erro.style.color = 'var(--md-error)';
      }
      botao.disabled = false;
      botao.textContent = 'Entrar';
    };
    botao.addEventListener('click', tentar);
    usuario.addEventListener('keydown', (evento) => {
      if (evento.key === 'Enter') campo.focus();
    });
    campo.addEventListener('keydown', (evento) => {
      if (evento.key === 'Enter') tentar();
    });

    limpar(container).append(
      el('div', { class: 'painel' },
        el('p', { class: 'painel__titulo' }, '🔐 Painel do administrador'),
        el('p', { class: 'painel__texto' },
          'A senha fica guardada somente neste aparelho. Sem ela, o painel não mostra nada.'),
        el('div', { class: 'campo' }, usuario),
        el('div', { class: 'campo' }, campo),
        botao,
        erro,
      ),
    );
    return { destruir };
  }

  // -------------------------------------------------------------- painel ---
  const resumo = el('div', { class: 'painel__stats' });
  const lista = el('div', { class: 'lista' });
  const canal = el('div', { class: 'painel__texto' });
  const listaDonos = el('div', { class: 'lista' });
  let ultimoCanal = null;

  // ------------------------------------------- notificações (ntfy) ----------
  const pintarCanal = (info) => {
    ultimoCanal = info?.topico || null;
    limpar(canal);
    if (!ultimoCanal) {
      canal.append('Canal indisponível — confirme se a migration 20260929_04 foi aplicada.');
      return;
    }
    canal.append(
      el('span', { class: 'item-lista__ref' }, `ntfy.sh/${ultimoCanal}`),
      el('span', { class: 'item-lista__meta' },
        info.ativo ? 'notificações ligadas' : 'notificações desligadas no banco'),
    );
  };

  const testar = async (evento) => {
    const botao = evento.target;
    botao.disabled = true;
    try {
      await painelTestar();
      toast('Teste enviado — deve chegar no seu celular em segundos', 'ok', 4200);
    } catch (falha) {
      toast(`Não foi possível enviar: ${falha?.message || falha}`, 'erro');
    }
    botao.disabled = false;
  };

  const copiarCanal = async () => {
    if (!ultimoCanal) return;
    try {
      await navigator.clipboard.writeText(ultimoCanal);
      toast('Canal copiado — cole no app ntfy em “Assinar canal”', 'ok', 4200);
    } catch {
      toast(`Copie manualmente: ${ultimoCanal}`, 'info', 6000);
    }
  };

  const abrirCanal = () => {
    if (ultimoCanal) window.open(`https://ntfy.sh/${ultimoCanal}`, '_blank', 'noopener');
  };

  // ------------------------------------------- aparelhos do dono -------------
  const pintarDonos = (itens) => {
    limpar(listaDonos);
    if (!itens.length) {
      listaDonos.append(el('p', { class: 'vazio' }, 'Nenhum aparelho do dono registrado ainda.'));
      return;
    }
    itens.forEach((d) => {
      listaDonos.append(
        el('div', {
          class: 'item-lista',
          dataset: { status: d.notif_ok ? 'permitido' : 'pendente' },
        },
          el('span', { class: 'item-lista__ref' },
            `${d.modelo || 'aparelho não identificado'} · ${d.plataforma || '—'}`),
          el('span', { class: 'item-lista__meta' },
            `visto ${formatarData(Date.parse(d.visto_em))}`),
          el('div', { class: 'painel__linha', style: { justifyContent: 'flex-start', gap: '8px' } },
            el('button', {
              class: `btn btn--small ${d.notif_ok ? 'btn--filled' : 'btn--outline'}`,
              type: 'button',
              onclick: async (evento) => {
                evento.target.disabled = true;
                try {
                  await painelMarcarDono(d.device, !d.notif_ok);
                  await carregar();
                } catch (falha) {
                  toast(`Não foi possível: ${falha?.message || falha}`, 'erro');
                  evento.target.disabled = false;
                }
              },
            }, d.notif_ok ? '🔔 recebendo ✅' : '🔕 marcar como recebendo'),
          ),
        ),
      );
    });
  };

  const pintarResumo = (r) => {
    limpar(resumo).append(
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, String(r.pendentes)),
        el('span', { class: 'stat__rotulo' }, 'aguardando'),
      ),
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, String(r.permitidos)),
        el('span', { class: 'stat__rotulo' }, 'liberados'),
      ),
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, String(r.bloqueados)),
        el('span', { class: 'stat__rotulo' }, 'bloqueados'),
      ),
    );
  };

  const acao = (item, status, rotulo, classe) =>
    el('button', {
      class: `btn btn--small ${classe}`,
      type: 'button',
      onclick: async (evento) => {
        evento.target.disabled = true;
        try {
          await painelDefinir(item.device, status);
          toast(
            status === 'permitido' ? 'Aparelho liberado'
              : status === 'bloqueado' ? 'Aparelho bloqueado' : 'De volta à fila',
            'ok',
            1500,
          );
          await carregar();
        } catch (falha) {
          toast(`Não foi possível: ${falha?.message || falha}`, 'erro');
          evento.target.disabled = false;
        }
      },
    }, rotulo);

  /** 🗑️ Excluir com confirmação em dois toques (sem dialog nativo). */
  const excluir = (item) => {
    let voltarTimer = null;
    const botao = el('button', {
      class: 'btn btn--small btn--danger',
      type: 'button',
      onclick: async (evento) => {
        const alvo = evento.currentTarget || evento.target;
        if (alvo.dataset.confirmar !== 'sim') {
          alvo.dataset.confirmar = 'sim';
          alvo.textContent = '🗑️ Confirmar?';
          voltarTimer = setTimeout(() => {
            alvo.dataset.confirmar = '';
            alvo.textContent = '🗑️ Excluir';
          }, 4000);
          return;
        }
        clearTimeout(voltarTimer);
        alvo.disabled = true;
        try {
          await painelExcluir(item.device);
          toast('Aparelho excluído — se abrir o app de novo, ele pede acesso outra vez', 'ok', 3400);
          await carregar();
        } catch (falha) {
          toast(`Não foi possível excluir: ${falha?.message || falha}`, 'erro');
          alvo.disabled = false;
        }
      },
    }, '🗑️ Excluir');
    return botao;
  };

  const pintarLista = (itens) => {
    limpar(lista);
    if (!itens.length) {
      lista.append(el('p', { class: 'vazio' }, 'Nenhum aparelho registrado ainda.'));
      return;
    }
    itens.forEach((item) => {
      lista.append(
        el('div', { class: 'item-lista', dataset: { status: item.status } },
          el('span', { class: 'item-lista__ref' },
            `${ROTULO[item.status] || item.status} · ${item.modelo || 'aparelho não identificado'}`),
          el('span', { class: 'item-lista__meta' },
            `${item.ip_atual || 'sem IP'} · pediu ${formatarData(Date.parse(item.criado_em))}`
            + ` · últ. acesso ${item.ultimo_acesso ? formatarData(Date.parse(item.ultimo_acesso)) : '—'}`
            + ` · ${item.acessos || 0} aberturas`),
          el('div', { class: 'painel__linha', style: { justifyContent: 'flex-start', flexWrap: 'wrap', gap: '8px' } },
            item.status !== 'permitido' ? acao(item, 'permitido', '✅ Liberar', 'btn--filled') : null,
            item.status !== 'bloqueado' ? acao(item, 'bloqueado', '⛔ Bloquear', 'btn--danger') : null,
            item.status !== 'pendente' ? acao(item, 'pendente', '⏳ Voltar à fila', 'btn--outline') : null,
            excluir(item),
          ),
        ),
      );
    });
  };

  async function carregar() {
    try {
      const [itens, r, notif, donos] = await Promise.all([
        painelListar(),
        painelResumo(),
        painelNotificacoes(),
        painelDonos(),
      ]);
      pintarResumo(r);
      pintarLista(itens);
      pintarCanal(notif);
      pintarDonos(donos);
    } catch (falha) {
      if (/token/i.test(falha?.message || '')) {
        sairDoPainel();
        toast('Sessão do painel expirou — entre de novo', 'info');
        aoAtualizar?.();
        return;
      }
      toast(`Painel indisponível: ${falha?.message || falha}`, 'erro');
    }
  }

  limpar(container).append(
    el('div', { class: 'painel' },
      el('p', { class: 'painel__titulo' }, '🛡️ Painel do administrador'),
      el('p', { class: 'painel__texto' },
        'Aprove só os aparelhos que você conhece. Use 🗑️ Excluir para tirar um aparelho da lista '
        + '(se ele abrir o app de novo, volta a pedir acesso). A lista atualiza sozinha a cada 20 s.'),
      resumo,
      el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' } },
        el('button', { class: 'btn btn--tonal btn--small', type: 'button', onclick: () => carregar() }, 'Atualizar agora'),
        el('button', {
          class: 'btn btn--outline btn--small',
          type: 'button',
          onclick: async (evento) => {
            const alvo = evento.currentTarget || evento.target;
            if (alvo.dataset.confirmar !== 'sim') {
              alvo.dataset.confirmar = 'sim';
              alvo.textContent = '🧹 Confirmar limpeza?';
              setTimeout(() => {
                alvo.dataset.confirmar = '';
                alvo.textContent = '🧹 Limpar bloqueados';
              }, 4000);
              return;
            }
            alvo.disabled = true;
            try {
              const n = await painelLimpar('bloqueado');
              toast(n ? `${n} aparelho(s) bloqueado(s) excluído(s)` : 'Nenhum bloqueado para excluir', 'ok', 3400);
              await carregar();
            } catch (falha) {
              toast(`Não foi possível limpar: ${falha?.message || falha}`, 'erro');
            }
            alvo.disabled = false;
          },
        }, '🧹 Limpar bloqueados'),
        el('button', {
          class: 'btn btn--outline btn--small',
          type: 'button',
          onclick: () => onConfiguracoes?.(),
        }, '⚙️ Configurações técnicas'),
        el('button', {
          class: 'btn btn--danger btn--small',
          type: 'button',
          onclick: () => {
            sairDoPainel();
            toast('Saída do painel — este aparelho não guarda mais a senha', 'info');
            onSair?.();
          },
        }, 'Sair do painel'),
      ),
    ),
    lista,
    el('div', { class: 'painel', style: { marginTop: '14px' } },
      el('p', { class: 'painel__titulo' }, '🔔 Notificações'),
      el('p', { class: 'painel__texto' },
        'Avisa no seu celular quando alguém pedir acesso. Usa o app gratuito ntfy (Android/iOS) '
        + 'ou o site ntfy.sh: assine o canal abaixo e toque em “Enviar teste”.'),
      canal,
      el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' } },
        el('button', { class: 'btn btn--filled btn--small', type: 'button', onclick: testar },
          '🔔 Enviar teste'),
        el('button', { class: 'btn btn--tonal btn--small', type: 'button', onclick: copiarCanal },
          '📋 Copiar canal'),
        el('button', { class: 'btn btn--outline btn--small', type: 'button', onclick: abrirCanal },
          'Abrir ntfy'),
      ),
    ),
    el('div', { class: 'painel', style: { marginTop: '14px' } },
      el('p', { class: 'painel__titulo' }, '📱 Aparelhos do dono'),
      el('p', { class: 'painel__texto' },
        'Aparelhos onde você já abriu o painel. Depois do teste, marque ✅ nos que estão recebendo '
        + 'a notificação — assim você sabe quais celulares estão avisando.'),
      listaDonos,
    ),
  );

  // Registra este aparelho como “aparelho do dono” (uma vez por abertura).
  registrarPainelDono().catch(() => null);

  carregar();
  timer = setInterval(carregar, 20000);
  return { destruir };
}