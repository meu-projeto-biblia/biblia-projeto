-- ============================================================================
--  MIGRATION 2026-10-18 · PALAVRAS — linha do tempo (versículo salvo com data)
--
--  O que é: na leitura, tocar num versículo → “✝ Palavra” salva o versículo
--  COM A DATA em que foi lido; a tela “Minhas Palavras” mostra a linha do tempo
--  (data + a Palavra em si) e o atalho fica no cabeçalho do app.
--
--  • Uma Palavra por versículo POR DIA (unique user_id+versiculo_id+dia):
--    toque repetido no mesmo dia não duplica; ler noutro dia cria novo item.
--  • Mesmo modelo dos favoritos: user_id = UUID anônimo do aparelho (gerado em
--    src/utils/device.js) e o isolamento é por ele na policy (RLS).
--  • O app grava primeiro no IndexedDB (offline) e sincroniza quando houver
--    rede — igual favoritos/progresso.
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

create table if not exists public.palavras (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,                    -- UUID anônimo local (LocalStorage)
  versiculo_id bigint not null
               references public.versiculos (id) on delete cascade on update cascade,
  referencia   text,                             -- ex.: 'João 3:16'
  texto        text not null,                    -- a Palavra em si (texto do versículo)
  dia          date not null default current_date,
  criado_em    timestamptz not null default now(),
  constraint palavras_uma_por_dia unique (user_id, versiculo_id, dia)
);

comment on column public.palavras.user_id is
  'UUID anônimo do dispositivo (o mesmo dos favoritos — src/utils/device.js).';

create index if not exists idx_palavras_user on public.palavras (user_id, criado_em desc);

alter table public.palavras enable row level security;

-- Mesma regra dos favoritos: o dispositivo só escreve registros com user_id.
drop policy if exists palavras_por_usuario on public.palavras;
create policy palavras_por_usuario on public.palavras
  for all to anon, authenticated
  using (user_id is not null)
  with check (user_id is not null);

grant select, insert, update, delete on public.palavras to anon, authenticated;
