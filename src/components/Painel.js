/**
 * ============================================================================
 *  Painel.js — painel do dono (rota #/painel), protegido por usuário + senha
 *
 *  • Fila de aparelhos: IP · modelo (ex.: “Pixel 7”) · quando pediu · últimos
 *    acessos — com ✅ liberar, ⛔ bloquear, ⏳ voltar para pendente e 🗑️ excluir.
 *  • Notificações padrão do celular: ativa neste aparelho, lista quem está
 *    recebendo (✅/❌ automático, via retorno do serviço de push) e testa um a um.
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
  painelLimparRepetidos,
  notificacoesEstado,
  notificacoesAtivar,
  notificacoesDesativar,
  painelPushConfig,
  painelPushListar,
  painelPushTestar,
  painelPushRemover,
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
  // ------------------------------------- notificações (padrão do celular) ---
  const notifEstado = el('div', { class: 'painel__texto' });
  const listaPush = el('div', { class: 'lista' });

  // Um botão só para este aparelho: alterna “Ativar” ⇄ “Desativar” conforme o
  // estado atual (nada de dois botões separados).
  let estadoNotif = 'desligada';
  const botaoNotif = el('button', {
    class: 'btn btn--filled btn--small',
    type: 'button',
    style: { flex: '1 1 0', minWidth: '0' },
    onclick: async (evento) => {
      const alvo = evento.currentTarget;
      alvo.disabled = true;
      const ativando = estadoNotif !== 'ativa';
      try {
        if (ativando) {
          await notificacoesAtivar();
          toast('Notificações ativadas neste aparelho ✅', 'ok', 3600);
        } else {
          await notificacoesDesativar();
          toast('Notificações desligadas neste aparelho', 'info', 3200);
        }
        await carregar();
      } catch (falha) {
        const acao = ativando ? 'ativar' : 'desligar';
        toast(`Não foi possível ${acao}: ${falha?.message || falha}`, 'erro', 5200);
      }
      alvo.disabled = false;
    },
  });
  const atualizarBotaoNotif = () => {
    const ativa = estadoNotif === 'ativa';
    // Rótulo curto para caber ao lado do “Testar todos” (o title explica).
    botaoNotif.textContent = ativa ? '🔕 Desativar' : '🔔 Ativar';
    botaoNotif.className = `btn btn--small ${ativa ? 'btn--outline' : 'btn--filled'}`;
    botaoNotif.title = ativa
      ? 'Desligar as notificações neste aparelho'
      : 'Ativar as notificações neste aparelho';
    botaoNotif.hidden = estadoNotif === 'indisponivel';
  };

  const pintarNotifLocal = (estado, cfg) => {
    estadoNotif = estado;
    const quantos = cfg?.inscritos ? ` · ${cfg.inscritos} aparelho(s) inscrito(s)` : '';
    const texto = estado === 'ativa' ? '✅ Notificações ativadas neste aparelho'
      : estado === 'negada' ? '⛔ Permissão bloqueada no navegador — libere nas configurações do site'
        : estado === 'indisponivel' ? '⚠️ Este navegador não suporta notificações'
          : '🔕 Notificações desligadas neste aparelho';
    limpar(notifEstado).append(`${texto}${quantos}`);
    atualizarBotaoNotif();
  };

  const pintarPush = (itens) => {
    limpar(listaPush);
    if (!itens.length) {
      listaPush.append(el('p', { class: 'vazio' }, 'Nenhum aparelho recebendo ainda — ative acima.'));
      return;
    }
    itens.forEach((p) => {
      const status = p.ultimo_ok === true ? '✅ recebendo'
        : p.ultimo_ok === false ? '❌ não recebeu'
          : '';
      listaPush.append(
        el('div', {
          class: 'item-lista',
          dataset: { status: p.ultimo_ok === false ? 'bloqueado' : p.ultimo_ok ? 'permitido' : 'pendente' },
        },
          el('span', { class: 'item-lista__ref' },
            `${p.modelo || 'aparelho não identificado'} · ${p.plataforma || '—'}`),
          el('span', { class: 'item-lista__meta' },
            [status, p.ultimo_envio ? formatarData(Date.parse(p.ultimo_envio)) : '']
              .filter(Boolean).join(' · ')),
          el('div', { class: 'painel__linha', style: { justifyContent: 'flex-start', gap: '8px' } },
            el('button', {
              class: 'btn btn--small btn--outline',
              type: 'button',
              onclick: async (evento) => {
                const alvo = evento.currentTarget;
                alvo.disabled = true;
                try {
                  await painelPushTestar(p.device);
                  toast('Teste enviado — aguarde alguns segundos e toque em “Atualizar agora”', 'ok', 4600);
                } catch (falha) {
                  toast(`Não foi possível testar: ${falha?.message || falha}`, 'erro');
                }
                alvo.disabled = false;
              },
            }, '🔔 Testar este'),
            el('button', {
              class: 'btn btn--small btn--danger',
              type: 'button',
              onclick: async (evento) => {
                const alvo = evento.currentTarget;
                if (alvo.dataset.confirmar !== 'sim') {
                  alvo.dataset.confirmar = 'sim';
                  alvo.textContent = '🗑️ Confirmar?';
                  setTimeout(() => {
                    alvo.dataset.confirmar = '';
                    alvo.textContent = '🗑️ Remover';
                  }, 4000);
                  return;
                }
                alvo.disabled = true;
                try {
                  await painelPushRemover(p.device);
                  toast('Notificação removida deste aparelho', 'ok', 3000);
                  await carregar();
                } catch (falha) {
                  toast(`Não foi possível remover: ${falha?.message || falha}`, 'erro');
                  alvo.disabled = false;
                }
              },
            }, '🗑️ Remover'),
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
          // Se o pedido venceu enquanto o painel estava aberto, some já.
          await carregar().catch(() => null);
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
      const criadoEm = Date.parse(item.criado_em);
      const minutosRestantes = Number.isFinite(criadoEm)
        ? Math.max(0, Math.ceil((criadoEm + 60 * 60 * 1000 - Date.now()) / 60000))
        : null;
      const validade = item.status === 'pendente' && minutosRestantes != null
        ? ` · expira em ${minutosRestantes <= 0 ? 'instantes' : `${minutosRestantes} min`}`
        : '';
      lista.append(
        el('div', { class: 'item-lista', dataset: { status: item.status } },
          el('span', { class: 'item-lista__ref' },
            `${ROTULO[item.status] || item.status} · ${item.modelo || 'aparelho não identificado'}`),
          el('span', { class: 'item-lista__meta' },
            `${item.ip_atual || 'sem IP'}${item.local ? ` · 📍 ${item.local}` : ''}`
            + ` · pediu ${formatarData(Date.parse(item.criado_em))}`
            + validade
            + ` · últ. acesso ${item.ultimo_acesso ? formatarData(Date.parse(item.ultimo_acesso)) : '—'}`
            + ` · ${item.acessos || 0} aberturas`),
          el('div', { class: 'painel__linha', style: { justifyContent: 'flex-start', flexWrap: 'wrap', gap: '8px' } },
            item.status !== 'permitido' ? acao(item, 'permitido', '✅ Liberar', 'btn--filled') : null,
            item.status !== 'bloqueado' ? acao(item, 'bloqueado', '⛔ Bloquear', 'btn--danger') : null,
            excluir(item),
          ),
        ),
      );
    });
  };

  async function carregar() {
    try {
      const [itens, r, cfg, inscritos, estadoLocal] = await Promise.all([
        painelListar(),
        painelResumo(),
        painelPushConfig(),
        painelPushListar(),
        notificacoesEstado(),
      ]);
      pintarResumo(r);
      pintarLista(itens);
      pintarNotifLocal(estadoLocal, cfg);
      pintarPush(inscritos);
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
      resumo,
      el('p', { class: 'painel__texto', style: { marginTop: '8px', marginBottom: '0' } },
        'Pedidos pendentes valem por 1 hora. Se não forem aceitos, desaparecem sozinhos.'),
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
          title: 'Remove pedidos pendentes repetidos; mantém o mais recente de cada IP + navegador',
          onclick: async (evento) => {
            const alvo = evento.currentTarget || evento.target;
            if (alvo.dataset.confirmar !== 'sim') {
              alvo.dataset.confirmar = 'sim';
              alvo.textContent = '🧹 Confirmar repetidos?';
              setTimeout(() => {
                alvo.dataset.confirmar = '';
                alvo.textContent = '🧹 Limpar repetidos';
              }, 4000);
              return;
            }
            alvo.disabled = true;
            try {
              const n = await painelLimparRepetidos();
              toast(n ? `${n} pedido(s) repetido(s) removido(s)` : 'Nenhum pedido repetido para remover', 'ok', 3400);
              await carregar();
            } catch (falha) {
              toast(`Não foi possível limpar: ${falha?.message || falha}`, 'erro');
            } finally {
              alvo.dataset.confirmar = '';
              alvo.textContent = '🧹 Limpar repetidos';
              alvo.disabled = false;
            }
          },
        }, '🧹 Limpar repetidos'),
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
      notifEstado,
      el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px' } },
        botaoNotif,
        el('button', {
          class: 'btn btn--tonal btn--small',
          type: 'button',
          style: { flex: '1 1 0', minWidth: '0' },
          onclick: async (evento) => {
            const alvo = evento.currentTarget;
            alvo.disabled = true;
            try {
              await painelPushTestar(null);
              toast('Teste enviado para todos os aparelhos inscritos', 'ok', 4200);
            } catch (falha) {
              toast(`Não foi possível testar: ${falha?.message || falha}`, 'erro');
            }
            alvo.disabled = false;
          },
        }, '📣 Testar todos'),
      ),
      listaPush,
    ),
  );

  carregar();
  timer = setInterval(carregar, 20000);
  return { destruir };
}