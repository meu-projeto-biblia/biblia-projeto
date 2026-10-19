-- ============================================================================
-- MIGRATION 2026-10-18 · PALAVRAS — título de perícope também vira Palavra
--
-- A linha do tempo “Palavras” passa a aceitar, além do versículo, o TÍTULO da
-- perícope (ex.: “A criação do céu e da terra…”). O título é ancorado no
-- versículo onde ele começa (para “Minhas Palavras” abrir a leitura no lugar
-- certo), mas é um registro PRÓPRIO: no mesmo dia a pessoa pode salvar o
-- versículo E o título dele, sem um apagar o outro.
--
-- • `tipo`: 'versiculo' (padrão — registros existentes) ou 'titulo'.
-- • A unicidade passa a considerar o tipo: 1 Palavra por versículo + 1 por
--   título, por dia.
--
-- Idempotente. Aplicar: npm run db:migrar
-- ============================================================================

alter table public.palavras
  add column if not exists tipo text not null default 'versiculo';

alter table public.palavras
  drop constraint if exists palavras_tipo_valido;

alter table public.palavras
  add constraint palavras_tipo_valido check (tipo in ('versiculo', 'titulo'));

alter table public.palavras
  drop constraint if exists palavras_uma_por_dia;

alter table public.palavras
  add constraint palavras_uma_por_dia unique (user_id, versiculo_id, tipo, dia);

comment on column public.palavras.tipo is
  'O que foi salvo: o versículo inteiro (versiculo) ou o título da perícope (titulo).';
