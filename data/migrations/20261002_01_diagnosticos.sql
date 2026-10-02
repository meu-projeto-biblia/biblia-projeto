-- ============================================================================
--  MIGRATION 2026-10-02 · DIAGNÓSTICOS DO APARELHO (para achar bugs sem adivinhar)
--
--  Por que existe: dois problemas do dono não conseguiam ser reproduzidos daqui
--  (o “voltar” fechando o app/aba e as notificações que não chegam). Em vez de
--  continuar no palpite, o APP grava no banco o que acontece no aparelho —
--  cada decisão de “voltar” (tela, ação, profundidade da trilha, se o navegador
--  ACEITOU o pushState) e cada erro ao ativar notificação.
--
--  Privacidade/segurança: só INSERT para `anon` (o app grava, não lê). A leitura
--  é feita pelo dono com a chave secreta (ou psql). Nada de dado pessoal: só
--  estado de navegação, mensagem de erro e o id anônimo do aparelho.
--
--  Idempotente. Aplicar: npm run db:migrar
-- ============================================================================

create table if not exists public.diagnosticos (
  id        bigserial primary key,
  device    text,
  tipo      text not null,
  dados     jsonb not null default '{}'::jsonb,
  criado_em timestamptz not null default now()
);

alter table public.diagnosticos enable row level security;

drop policy if exists diagnosticos_inserir on public.diagnosticos;
create policy diagnosticos_inserir on public.diagnosticos
  for insert to anon, authenticated
  with check (true);

grant insert on table public.diagnosticos to anon, authenticated;
grant usage, select on sequence public.diagnosticos_id_seq to anon, authenticated;

create index if not exists idx_diagnosticos_criado on public.diagnosticos (criado_em desc);
create index if not exists idx_diagnosticos_tipo on public.diagnosticos (tipo, criado_em desc);
