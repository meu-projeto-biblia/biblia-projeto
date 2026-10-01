/**
 * ============================================================================
 *  Settings.js — Ajustes: chaves de IA, conexão Supabase e dados técnicos.
 *  O modo avançado (conexão Supabase e dados técnicos) é alternado com
 *  7 toques no título “Ajustes” do cabeçalho.
 * ============================================================================
 */
import { el, limpar, toast } from '../utils/dom.js';
import { renderHealthChecker } from './HealthChecker.js';
import { adicionarChave, PROVEDORES } from '../services/aiService.js';
import { configurarSupabase, configuracaoAtual, desconectarSupabase } from '../services/supabaseClient.js';
import { atualizarAgora, forcarAtualizacaoTotal } from '../utils/registerSw.js';
import { getPrefs } from '../utils/device.js';

/**
 * @param {HTMLElement} container
 * @param {{
 *   onAtualizar: Function, buildAtual?: string,
 *   atualizacaoPendente?: boolean, ultimosVoltares?: string[]
 * }} opts
 */
export function renderAjustes(container, opts) {
  const { onAtualizar } = opts;

  const montar = () => {
    limpar(container);
    const avancado = Boolean(getPrefs().modoAvancado);

    // A instalação do PWA fica no botão do cabeçalho do app — aqui não entra
    // (esta tela é só chaves de IA + o modo avançado técnico).
    if (avancado) container.append(painelSupabase(opts, onAtualizar));
    container.append(painelAtualizacao(opts));
    container.append(painelChavesIA(onAtualizar));
  };

  montar();
  return { montar };
}

/**
 * Painel “Atualização do app” — mostra QUAL build está rodando neste aparelho e
 * dá a saída de emergência quando ele fica preso numa versão antiga.
 *
 * Por quê existe: um conserto já publicado continuou “aparecendo” no celular só
 * porque o PWA estava rodando o bundle antigo guardado em cache. Sem o selo e
 * sem um botão de limpar cache, ficamos caçando bug no lugar errado.
 */
function painelAtualizacao({ buildAtual, atualizacaoPendente, ultimosVoltares } = {}) {
  return el('section', { class: 'painel' },
    el('p', { class: 'painel__titulo' }, 'Atualização do app'),
    el('p', { class: 'item-lista__meta' },
      `Build em uso: ${buildAtual || '—'}`
      + (atualizacaoPendente ? ' · atualização pronta (aplico ao sair da leitura)' : '')),
    el('p', { class: 'campo__ajuda' },
      'Se o app estiver se comportando como a versão anterior, toque em “Limpar cache e recarregar”.'),
    el('div', { class: 'campo', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
      el('button', {
        class: 'btn btn--tonal',
        type: 'button',
        onclick: async () => {
          toast('Buscando a versão mais nova…', 'info', 1600);
          await atualizarAgora();
        },
      }, 'Atualizar agora'),
      el('button', {
        class: 'btn btn--tonal',
        type: 'button',
        title: 'Limpa o cache do app (os livros já baixados continuam guardados)',
        onclick: async () => {
          toast('Limpando o cache do app e recarregando…', 'info', 2200);
          await forcarAtualizacaoTotal();
        },
      }, 'Limpar cache e recarregar'),
    ),
    // Diagnóstico do “voltar”: tela + decisão de cada toque recente. “avisar”
    // em qualquer tela que NÃO seja Home/Painel/autorização é bug — o rastro
    // mostra exatamente onde aconteceu.
    ...(ultimosVoltares?.length
      ? [
        el('p', { class: 'campo__ajuda' }, 'Últimos toques de “voltar”:'),
        el('div', { class: 'item-lista__meta', style: { display: 'grid', gap: '2px' } },
          ...ultimosVoltares.map((linha) => el('span', {}, linha))),
      ]
      : []),
  );
}

/** Painel das chaves de IA (cadastro + Health Checker visual). */
function painelChavesIA(onAtualizar) {
  const selectProvedor = el('select', { 'aria-label': 'Provedor' });
  Object.values(PROVEDORES).forEach((p) => {
    selectProvedor.append(el('option', { value: p.id }, `${p.nome} — ${p.modelo}`));
  });

  const campoChave = el('input', {
    type: 'password',
    placeholder: 'Cole aqui a API key do provedor',
    autocomplete: 'off',
    'aria-label': 'Chave de API',
  });
  const campoModelo = el('input', { type: 'text', placeholder: 'Modelo (opcional)', 'aria-label': 'Modelo' });
  const selectPapel = el('select', { 'aria-label': 'Papel da chave' },
    el('option', { value: 'prioritaria' }, 'Prioritária (usa primeiro)'),
    el('option', { value: 'backup', selected: true }, 'Backup (assume no failover)'),
  );

  const painel = el('section', { class: 'painel', dataset: { chaves: 'painel' } },
    el('p', { class: 'painel__titulo' }, 'Chaves de IA (rotação e failover)'),
    el('div', { class: 'campo' }, el('label', {}, 'Provedor'), selectProvedor),
    el('div', { class: 'campo' }, el('label', {}, 'API key'), campoChave),
    el('div', { class: 'campo' }, el('label', {}, 'Modelo (opcional)'), campoModelo),
    el('div', { class: 'campo' }, el('label', {}, 'Papel'), selectPapel),
    el('button', {
      class: 'btn btn--tonal btn--full',
      type: 'button',
      onclick: () => {
        const valor = campoChave.value.trim();
        if (valor.length < 8) {
          toast('Cole uma API key válida', 'erro');
          return;
        }
        adicionarChave({
          provedor: selectProvedor.value,
          apiKey: valor,
          modelo: campoModelo.value.trim() || undefined,
          papel: selectPapel.value,
        });
        campoChave.value = '';
        campoModelo.value = '';
        toast('Chave salva no aparelho', 'ok');
        const destino = painel.querySelector('[data-health]');
        renderHealthChecker(limpar(destino), { onChange: onAtualizar });
        onAtualizar?.();
      },
    }, 'Adicionar chave'),
    el('div', { dataset: { health: 'true' } }),
  );

  const destino = painel.querySelector('[data-health]');
  renderHealthChecker(destino, { onChange: onAtualizar });
  return painel;
}

// ---------------------------------------------------------------------------
// Painel "Conexão Supabase" — permite habilitar o backend pelo próprio app
// (a chave PUBLICÁVEL pode ficar no LocalStorage: ela é pública por definição)
// ---------------------------------------------------------------------------
function painelSupabase(opts, onAtualizar) {
  const atual = configuracaoAtual();
  const campoUrl = el('input', {
    type: 'url',
    placeholder: 'https://SEU-REF.supabase.co',
    value: atual.url || '',
    'aria-label': 'URL do projeto Supabase',
    inputmode: 'url',
  });
  const campoChave = el('input', {
    type: 'password',
    placeholder: 'sb_publishable_... ou anon JWT',
    value: atual.anonKey && atual.origem === 'local' ? atual.anonKey : '',
    'aria-label': 'Chave pública do Supabase',
    autocomplete: 'off',
  });
  const resultado = el('p', { class: 'campo__ajuda' }, '');

  const selo = {
    env: '🟢 configurado pelo build (.env)',
    local: '🟢 configurado neste aparelho',
    nenhuma: '🔴 modo pacote estático (sem backend)',
  }[atual.origem];

  return el('section', { class: 'painel' },
    el('p', { class: 'painel__titulo' }, 'Conexão Supabase (modo avançado)'),
    el('p', { class: 'campo__ajuda' }, `Estado atual: ${selo}`),
    el('div', { class: 'campo' }, el('label', {}, 'Project URL'), campoUrl),
    el('div', { class: 'campo' }, el('label', {}, 'Chave pública (anon/publishable)'), campoChave),
    el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
      el('button', {
        class: 'btn btn--tonal btn--small',
        type: 'button',
        onclick: async (evento) => {
          const url = campoUrl.value.trim();
          const chave = campoChave.value.trim();
          if (!/^https?:\/\//.test(url) || chave.length < 20) {
            limpar(resultado).append('Informe a URL (https://…) e a chave pública completa.');
            resultado.style.color = 'var(--md-error)';
            return;
          }
          if (chave.startsWith('sb_secret_') || chave.startsWith('service_role')) {
            limpar(resultado).append('⛔ Essa é uma chave SECRETA. Use a chave publicável/anon.');
            resultado.style.color = 'var(--md-error)';
            return;
          }
          evento.target.textContent = 'Testando…';
          const teste = await configurarSupabase({ url, anonKey: chave });
          evento.target.textContent = 'Salvar e testar';
          if (teste.ok) {
            limpar(resultado).append(
              `✅ Conectado em ${teste.latencia} ms · ${teste.livros ?? '?'} livros no servidor.`,
            );
            resultado.style.color = 'var(--md-success)';
            await opts?.onSupabaseConfigurado?.();
            onAtualizar?.();
          } else {
            limpar(resultado).append(`❌ Falhou: ${teste.motivo} (verifique a chave e as policies).`);
            resultado.style.color = 'var(--md-error)';
          }
        },
      }, 'Salvar e testar'),
      el('button', {
        class: 'btn btn--outline btn--small',
        type: 'button',
        onclick: async () => {
          desconectarSupabase();
          campoChave.value = '';
          toast('Supabase desconectado — modo pacote estático', 'info');
          await opts?.onSupabaseConfigurado?.();
          onAtualizar?.();
        },
      }, 'Desconectar'),
    ),
    resultado,
  );
}
