/**
 * ============================================================================
 *  HealthChecker.js — semáforo visual das chaves de IA (Etapa 4.3)
 *
 *   Verde    → chave ATIVA (última requisição funcionou)
 *   Amarelo  → chave de RESERVA (pronta para assumir no failover)
 *   Vermelho → chave com ERRO (exibe o log da falha)
 * ============================================================================
 */
import { el, limpar, formatarData } from '../utils/dom.js';
import {
  resumoHealth,
  verificarSaude,
  verificarSaudeTodas,
  removerChave,
  definirPrioritaria,
  enviarRequisicaoEstudo,
  limparLog,
} from '../services/aiService.js';

const ROTULO_EVENTO = {
  sucesso: 'OK',
  erro: 'ERRO',
  'health-ok': 'HEALTH OK',
  'health-erro': 'HEALTH ERRO',
  'failover-esgotado': 'FAILOVER ESGOTADO',
  'sem-chaves': 'SEM CHAVES',
};

/** Renderiza (e mantém atualizado) o painel do Health Checker. */
export function renderHealthChecker(container, { onChange } = {}) {
  let ocupado = false;

  const redesenhar = () => {
    const resumo = resumoHealth();
    limpar(container);

    container.append(
      el('div', { class: 'contadores' },
        el('span', {}, '🟢 ', el('b', {}, String(resumo.contagem.verde)), ' ativas'),
        el('span', {}, '🟡 ', el('b', {}, String(resumo.contagem.amarelo)), ' reservas'),
        el('span', {}, '🔴 ', el('b', {}, String(resumo.contagem.vermelho)), ' com erro'),
      ),
    );

    if (resumo.semChaves) {
      container.append(
        el('p', { class: 'vazio', style: { marginTop: '10px' } },
          'Nenhuma chave cadastrada. Sem chaves, o botão “Estudar” entrega um roteiro offline gerado no aparelho.'),
      );
    } else {
      const semaforo = el('div', { class: 'semaforo' });
      resumo.chaves.forEach((chave) => {
        semaforo.append(linhaDeChave(chave, redesenhar, onChange, () => {
          ocupado = true;
        }, () => {
          ocupado = false;
        }));
      });
      container.append(semaforo);
    }

    container.append(
      acoesGlobais(resumo, redesenhar, onChange, () => ocupado, (v) => {
        ocupado = v;
      }),
    );
    container.append(caixaDeLog(resumo));
  };

  redesenhar();
  return { atualizar: redesenhar };
}

/** Uma linha do semáforo: luz + nome + detalhe + ações. */
function linhaDeChave(chave, redesenhar, onChange, ligarOcupado, desligarOcupado) {
  const acoes = el('div', { class: 'semaforo__acoes' },
    el('button', {
      class: 'btn btn--small btn--outline',
      type: 'button',
      title: 'Testar esta chave agora',
      onclick: async (evento) => {
        evento.stopPropagation();
        ligarOcupado();
        evento.target.textContent = '…';
        await verificarSaude(chave.id);
        desligarOcupado();
        redesenhar();
        onChange?.();
      },
    }, 'Testar'),
    chave.papel === 'prioritaria'
      ? null
      : el('button', {
          class: 'btn btn--small btn--tonal',
          type: 'button',
          title: 'Usar como prioritária',
          onclick: () => {
            definirPrioritaria(chave.id);
            redesenhar();
            onChange?.();
          },
        }, 'Priorizar'),
    el('button', {
      class: 'btn btn--small btn--danger',
      type: 'button',
      title: 'Remover chave',
      onclick: () => {
        removerChave(chave.id);
        redesenhar();
        onChange?.();
      },
    }, '✕'),
  );

  return el('div', { class: 'semaforo__linha' },
    el('span', { class: `luz luz--${chave.cor}`, 'aria-hidden': 'true' }),
    el('div', {},
      el('div', { class: 'semaforo__nome' },
        `${chave.nome}${chave.papel === 'prioritaria' ? ' · prioritária' : ''}`),
      el('div', { class: 'semaforo__detalhe' },
        `${chave.rotulo} — ${chave.detalhe} · ${chave.modelo} · ${chave.apiKeyMascarada}`),
    ),
    acoes,
  );
}

/** Botões globais: testar todas, pergunta real (failover ponta a ponta) e limpar log. */
function acoesGlobais(resumo, redesenhar, onChange, lerOcupado, definirOcupado) {
  const indisponivel = () => lerOcupado() || resumo.semChaves;
  return el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '12px' } },
    el('button', {
      class: 'btn btn--tonal btn--small',
      type: 'button',
      disabled: indisponivel(),
      onclick: async (evento) => {
        definirOcupado(true);
        evento.target.textContent = 'Testando…';
        await verificarSaudeTodas();
        definirOcupado(false);
        redesenhar();
        onChange?.();
      },
    }, 'Testar todas'),
    el('button', {
      class: 'btn btn--outline btn--small',
      type: 'button',
      disabled: indisponivel(),
      title: 'Dispara uma pergunta curta para validar o failover de ponta a ponta',
      onclick: async (evento) => {
        definirOcupado(true);
        evento.target.textContent = 'Perguntando…';
        const r = await enviarRequisicaoEstudo({
          pergunta: 'Responda apenas “ok” para testar a conexão.',
          contexto: 'Teste de health check do Projeto Bíblia.',
        });
        definirOcupado(false);
        evento.target.textContent = 'Testar pergunta real';
        redesenhar();
        const alvo = evento.target.parentElement;
        if (alvo) {
          alvo.prepend(
            el('p', { class: 'campo__ajuda', style: { marginTop: '8px', width: '100%' } },
              `Resposta via ${r.chave?.nome || 'fallback offline'} em ${r.ms} ms · tentativas: ${
                r.tentativas.length || 1
              }`),
          );
        }
        onChange?.();
      },
    }, 'Testar pergunta real'),
    el('button', {
      class: 'btn btn--outline btn--small',
      type: 'button',
      onclick: () => {
        limparLog();
        redesenhar();
        onChange?.();
      },
    }, 'Limpar log'),
  );
}

/** Log colapsável com as últimas falhas/sucessos (base do "Vermelho com log"). */
function caixaDeLog(resumo) {
  const log = resumo.log || [];
  if (!log.length) return el('div');
  const caixa = el('details', { style: { marginTop: '12px' } },
    el('summary', { style: { cursor: 'pointer', fontSize: '.78rem' } },
      `Log de falhas e failover (${log.length} entradas)`),
  );
  const pre = el('div', { class: 'log-download', style: { marginTop: '8px' } });
  log.slice(0, 15).forEach((entrada) => {
    const classe = entrada.evento === 'sucesso' || entrada.evento === 'health-ok' ? 'ok' : 'erro';
    pre.append(
      el('div', { class: classe },
        `[${formatarData(entrada.ts)}] ${(ROTULO_EVENTO[entrada.evento] || entrada.evento).toUpperCase()} ` +
        `${entrada.http ? `HTTP ${entrada.http} ` : ''}${entrada.mensagem || ''}`),
    );
  });
  caixa.append(pre);
  return caixa;
}
