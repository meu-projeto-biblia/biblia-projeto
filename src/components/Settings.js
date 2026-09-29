/**
 * ============================================================================
 *  Settings.js — Ajustes: instalar aplicativo (PWA) → conteúdo offline,
 *  chaves de IA e armazenamento. A configuração técnica (Supabase) e os dados
 *  de diagnóstico ficam no “modo avançado” (7 toques na versão, em Sobre).
 * ============================================================================
 */
import { el, limpar, numeroBr, formatarData, toast } from '../utils/dom.js';
import { renderHealthChecker } from './HealthChecker.js';
import { adicionarChave, PROVEDORES, listarChaves } from '../services/aiService.js';
import { estadoSalvo, medirArmazenamento, verificarDownload, descreverEstado, pedirPersistencia } from '../utils/downloader.js';
import { sincronizarFavoritos } from '../services/bibliaService.js';
import { configurarSupabase, configuracaoAtual, desconectarSupabase } from '../services/supabaseClient.js';
import { getUserId, getDeviceId, getPrefs, setPref } from '../utils/device.js';
import { falarComSw, atualizarAgora } from '../utils/registerSw.js';
import { estaInstalado, podeInstalar, instalar, ehIOS } from '../utils/install.js';

/**
 * @param {HTMLElement} container
 * @param {{
 *   estadoDownload: object|null,
 *   onIniciarDownload: Function, onCancelarDownload: Function,
 *   onLimparConteudo: Function, onAtualizar: Function
 * }} opts
 */
export function renderAjustes(container, opts) {
  const {
    estadoDownload = null,
    onIniciarDownload,
    onCancelarDownload,
    onLimparConteudo,
    onAtualizar,
  } = opts;

  const montar = (extra = {}) => {
    limpar(container);
    const avancado = Boolean(getPrefs().modoAvancado);
    // Primeiro o app, depois o conteúdo: enquanto a instalação estiver
    // disponível e o app ainda não estiver instalado, a seção de download nem
    // aparece (sem avisos nem bloqueios visíveis). No iOS/navegadores sem
    // prompt de instalação, o conteúdo fica disponível normalmente.
    const mostrarConteudo = estaInstalado() || !podeInstalar();

    // Já instalado? A seção de instalação simplesmente não aparece (nada de
    // status “instalado” na tela — quem está usando o app já sabe disso).
    if (!estaInstalado()) container.append(painelInstalar(() => montar()));
    if (mostrarConteudo) {
      container.append(
        painelDownload(extra.estadoDownload ?? estadoDownload, onIniciarDownload, onCancelarDownload, (e) => montar({ estadoDownload: e })),
      );
    }
    if (avancado) container.append(painelSupabase(opts, onAtualizar));
    container.append(painelChavesIA(onAtualizar));
    container.append(painelArmazenamento(onLimparConteudo, onAtualizar, avancado));
    container.append(painelSobre(avancado, () => montar()));
  };

  montar();

  // Dados assíncronos (estatísticas reais do dispositivo)
  Promise.all([medirArmazenamento(), verificarDownload()]).then(([arm, dl]) => {
    const alvo = container.querySelector('[data-stats-armazenamento]');
    if (!alvo) return;
    limpar(alvo).append(
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, arm.usadoMB != null ? `${arm.usadoMB} MB` : '—'),
        el('span', { class: 'stat__rotulo' }, 'em uso'),
      ),
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, arm.cotaMB != null ? `${arm.cotaMB} MB` : '—'),
        el('span', { class: 'stat__rotulo' }, 'cota do navegador'),
      ),
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, numeroBr(dl.versiculos)),
        el('span', { class: 'stat__rotulo' }, 'versículos locais'),
      ),
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, `${dl.livros}/66`),
        el('span', { class: 'stat__rotulo' }, 'livros com índice'),
      ),
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, arm.persistente ? 'sim' : 'não'),
        el('span', { class: 'stat__rotulo' }, 'armazenamento persistente'),
      ),
    );
  });

  return { montar };
}

/** Painel de instalação do PWA — aparece só enquanto o app não está instalado. */
function painelInstalar(recarregar) {
  const disponivel = podeInstalar();

  const conteudo = el('div');
  if (disponivel) {
    conteudo.append(
      el('button', {
        class: 'btn btn--filled btn--full',
        type: 'button',
        onclick: async (evento) => {
          evento.target.disabled = true;
          evento.target.textContent = 'Abrindo instalação…';
          const resultado = await instalar();
          if (resultado === 'instalado') toast('Aplicativo instalado!', 'ok');
          else if (resultado === 'recusado') toast('Instalação cancelada — dá para instalar depois', 'info');
          else toast('O navegador não abriu o prompt — use o menu do navegador', 'info', 4000);
          recarregar?.();
        },
      }, 'Instalar aplicativo'),
    );
  } else if (ehIOS()) {
    conteudo.append(
      el('ol', { class: 'lista-passos' },
        el('li', {}, 'Toque em Compartilhar (o quadrado com a seta ↑) na barra do Safari.'),
        el('li', {}, 'Escolha “Adicionar à Tela de Início”.'),
        el('li', {}, 'Abra a Bíblia pelo ícone criado e volte aqui para baixar o conteúdo.'),
      ),
    );
  } else {
    conteudo.append(
      el('button', {
        class: 'btn btn--tonal btn--full',
        type: 'button',
        onclick: () => window.location.reload(),
      }, 'Tentar instalar novamente'),
      el('p', { class: 'campo__ajuda', style: { marginTop: '8px' } },
        'O botão “Instalar aplicativo” aparece aqui assim que o navegador liberar. ' +
        'Você também pode usar o menu do navegador (⋮) → “Instalar aplicativo” / “Adicionar à tela inicial”.'),
    );
  }

  return el('section', { class: 'painel' },
    el('p', { class: 'painel__titulo' }, 'Instalar aplicativo'),
    el('p', { class: 'painel__texto' },
      'Instale a Bíblia na tela de início para abrir em tela cheia, como um app comum — ' +
      'e depois baixe o conteúdo para ler sem internet.'),
    conteudo,
  );
}

/** Painel 2: conteúdo offline — barra de progresso e log por livro. */
function painelDownload(estado, onIniciar, onCancelar, refletir) {
  const descricao = descreverEstado(estado);
  const ativo = Boolean(estado?.ativo);

  const painel = el('section', { class: 'painel' },
    el('p', { class: 'painel__titulo' }, 'Bíblia offline (conteúdo)'),
    el('p', { class: 'painel__texto' },
      'Grava os 66 livros (31.105 versículos) no aparelho, livro por livro, para leitura 100% ' +
      'offline. A tela continua responsiva durante o download.'),
    el('div', { class: 'progress progress--grande', role: 'progressbar' },
      el('div', { class: 'progress__bar', style: { width: `${descricao.porcentagem}%` } })),
    el('p', { class: 'progress__label', style: { marginTop: '6px' } },
      `${descricao.porcentagem}% · ${descricao.titulo}`),
    el('p', { class: 'painel__texto', style: { marginTop: '6px' } }, descricao.detalhe),
  );

  const acoes = el('div', { class: 'painel__linha', style: { marginTop: '12px' } },
    el('button', {
      class: 'btn btn--filled',
      type: 'button',
      disabled: ativo,
      onclick: async (evento) => {
        evento.target.disabled = true;
        evento.target.textContent = 'Baixando…';
        const controle = onIniciar?.((novoEstado) => refletir?.(novoEstado));
        if (controle?.promessa) await controle.promessa;
        evento.target.disabled = false;
        evento.target.textContent = 'Baixar Bíblia completa';
      },
    }, estado?.status === 'concluido' ? 'Verificar novamente' : 'Baixar Bíblia completa'),
    el('button', {
      class: 'btn btn--danger',
      type: 'button',
      disabled: !ativo,
      onclick: () => onCancelar?.(),
    }, 'Cancelar'),
  );

  painel.append(acoes);

  // Log por livro (status em tempo real)
  const detalhes = estado?.detalhes || [];
  if (detalhes.length) {
    const log = el('div', { class: 'log-download' });
    detalhes.slice(-40).forEach((d) => {
      const classe = d.status === 'pronto' ? 'ok' : d.status === 'erro' || d.status === 'sem-dados' ? 'erro' : '';
      const origem = d.origem ? ` [${d.origem}]` : '';
      const versiculos = d.versiculos ? ` · ${numeroBr(d.versiculos)} vers.` : '';
      const ms = d.ms ? ` · ${(d.ms / 1000).toFixed(1)}s` : '';
      log.append(el('div', { class: classe }, `${d.livro.nome}: ${d.status}${origem}${versiculos}${ms}${d.erro ? ` — ${d.erro}` : ''}`));
    });
    painel.append(log);
  }
  return painel;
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
    el('p', { class: 'painel__texto' },
      'As chaves ficam apenas no LocalStorage deste aparelho. Se a prioritária falhar ' +
      '(401/429/500 ou queda de rede), a próxima assume automaticamente em milissegundos.'),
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

/** Painel de armazenamento e manutenção local. */
function painelArmazenamento(onLimparConteudo, onAtualizar, avancado = false) {
  // O pedido manual de persistência só existe no modo avançado — no uso normal
  // ele é feito automaticamente pela própria rotina de download.
  const botaoPersistencia = avancado
    ? el('button', {
      class: 'btn btn--outline btn--small',
      type: 'button',
      title: 'Pede armazenamento persistente ao navegador (evita limpeza automática)',
      onclick: async () => {
        const ok = await pedirPersistencia();
        toast(
          ok ? 'Armazenamento marcado como persistente' : 'O navegador negou a persistência',
          ok ? 'ok' : 'erro',
        );
      },
    }, 'Pedir persistência')
    : null;

  return el('section', { class: 'painel' },
    el('p', { class: 'painel__titulo' }, 'Armazenamento local'),
    el('div', { class: 'painel__stats', dataset: { statsArmazenamento: 'true' } },
      el('div', { class: 'stat' },
        el('span', { class: 'stat__valor' }, '…'),
        el('span', { class: 'stat__rotulo' }, 'calculando'),
      ),
    ),
    el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' } },
      el('button', {
        class: 'btn btn--tonal btn--small',
        type: 'button',
        onclick: async () => {
          const r = await sincronizarFavoritos();
          toast(`Favoritos sincronizados · enviados: ${r.enviados} · recebidos: ${r.recebidos}`, 'ok');
        },
      }, 'Sincronizar favoritos'),
      el('button', {
        class: 'btn btn--danger btn--small',
        type: 'button',
        onclick: async () => {
          if (!confirm('Apagar TODOS os dados do aplicativo neste aparelho (Bíblia baixada, favoritos, progresso e caches)?')) return;
          await onLimparConteudo?.();
          toast('Conteúdo local apagado', 'info');
          onAtualizar?.();
        },
      }, 'Apagar conteúdo local'),
      botaoPersistencia,
    ),
  );
}

/** Painel “Sobre” simplificado (o modo avançado revela os dados técnicos). */
function painelSobre(avancado = false, aoTrocarModo) {
  const painel = el('section', { class: 'painel' },
    el('p', { class: 'painel__titulo' }, 'Sobre'),
    el('p', { class: 'painel__texto' },
      'Bíblia ARC — Almeida Revista e Corrigida, edição 1948 (o texto usado pela CCB). ' +
      '66 livros · 31.105 versículos · 1.935 títulos de seção.'),
    el('p', { class: 'campo__ajuda' },
      'Último download: ', el('b', { dataset: { ultimoDownload: 'true' } }, '…'),
      ' · Código MIT · texto bíblico © SBB (uso pessoal).'),
  );

  // Versão: 7 toques ligam/desligam o modo avançado (config técnica oculta).
  const versao = el('p', {
    class: 'campo__ajuda',
    style: { marginTop: '8px' },
    title: 'Toque 7 vezes para o modo avançado',
  }, `Versão 1.0.0${avancado ? ' · modo avançado' : ''}`);
  let toques = 0;
  let timer = null;
  versao.addEventListener('click', () => {
    toques += 1;
    clearTimeout(timer);
    timer = setTimeout(() => { toques = 0; }, 900);
    if (toques >= 7) {
      toques = 0;
      const novo = !getPrefs().modoAvancado;
      setPref('modoAvancado', novo);
      toast(novo ? 'Modo avançado ativado' : 'Modo avançado desativado', 'info');
      aoTrocarModo?.();
    }
  });
  painel.append(versao);

  if (avancado) {
    painel.append(
      el('div', { class: 'painel__stats' },
        el('div', { class: 'stat' },
          el('span', { class: 'stat__valor', dataset: { swVersao: 'true' } }, '—'),
          el('span', { class: 'stat__rotulo' }, 'service worker'),
        ),
        el('div', { class: 'stat' },
          el('span', { class: 'stat__valor' }, getUserId().slice(0, 8)),
          el('span', { class: 'stat__rotulo' }, 'UUID anônimo'),
        ),
        el('div', { class: 'stat' },
          el('span', { class: 'stat__valor' }, getDeviceId().slice(0, 8)),
          el('span', { class: 'stat__rotulo' }, 'dispositivo'),
        ),
      ),
      el('p', { class: 'campo__ajuda' },
        'Chaves de IA cadastradas: ', el('b', {}, String(listarChaves().length))),
      el('button', {
        class: 'btn btn--outline btn--small',
        type: 'button',
        style: { marginTop: '10px' },
        onclick: () => atualizarAgora(),
      }, 'Buscar atualização agora'),
    );
    falarComSw({ type: 'SW_VERSION' }, { timeout: 2500 }).then((r) => {
      const alvo = painel.querySelector('[data-sw-versao]');
      if (alvo) alvo.textContent = r?.version ? `v${r.version}` : 'inativo';
    });
  }

  // Último download vem do meta do IndexedDB (assíncrono, não bloqueia o render).
  estadoSalvo()
    .then((est) => {
      const alvo = painel.querySelector('[data-ultimo-download]');
      if (alvo) alvo.textContent = est?.terminadoEm ? formatarData(est.terminadoEm) : '—';
    })
    .catch(() => null);

  return painel;
}

export { estadoSalvo };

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
    el('p', { class: 'painel__texto' },
      'Cole a URL do projeto e a chave PÚBLICA (publishable/anon) para habilitar leitura remota, ' +
      'favoritos sincronizados e os RPCs de similaridade/Textus. Nunca use aqui a chave secreta ' +
      '(sb_secret_…): ela é só para os scripts deste repositório.') ,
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
