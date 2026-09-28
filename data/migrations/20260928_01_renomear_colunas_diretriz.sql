-- ============================================================================
--  MIGRATION 2026-09-28 · renomear colunas para a NOMENCLATURA DA DIRETRIZ
--
--  Antes → Depois
--    livros.abrev                → livros.abreviacao
--    livros.capitulos            → livros.total_capitulos
--    versiculos.numero           → versiculos.versiculo
--    referencias.versiculo_id    → referencias.versiculo_origem_id
--    referencias.destino_versiculo_id → referencias.versiculo_destino_id
--    textus_receptus.grego       → textus_receptus.texto_grego
--    textus_receptus.numero      → textus_receptus.versiculo
--
--  NÃO são renomeadas (já coincidem com a diretriz):
--    favoritos.versiculo_id · textus_receptus.versiculo_id · progresso_leitura.*
--
--  Idempotente: pode rodar quantas vezes quiser (checa information_schema).
--  Aplicar:  npm run db:migrar
--  Depois:   npm run db:apply   (recria as RPCs já com os nomes novos)
-- ============================================================================

do $$
declare
  renomeacoes constant text[][] := array[
    ['livros', 'abrev', 'abreviacao'],
    ['livros', 'capitulos', 'total_capitulos'],
    ['versiculos', 'numero', 'versiculo'],
    ['referencias', 'versiculo_id', 'versiculo_origem_id'],
    ['referencias', 'destino_versiculo_id', 'versiculo_destino_id'],
    ['textus_receptus', 'grego', 'texto_grego'],
    ['textus_receptus', 'numero', 'versiculo']
  ];
  r text[];
  existe_antiga boolean;
  existe_nova boolean;
begin
  foreach r slice 1 in array renomeacoes loop
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = r[1] and column_name = r[2]
    ) into existe_antiga;

    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = r[1] and column_name = r[3]
    ) into existe_nova;

    if existe_antiga and not existe_nova then
      execute format('alter table public.%I rename column %I to %I', r[1], r[2], r[3]);
      raise notice 'renomeado: %.% -> %', r[1], r[2], r[3];
    elsif existe_nova then
      raise notice 'já renomeado (ignorado): %.%', r[1], r[3];
    else
      raise notice 'coluna ausente (ignorado): %.%', r[1], r[2];
    end if;
  end loop;
end $$;

-- As views de compatibilidade (que só existiam por causa da diferença de nomes)
-- deixam de fazer sentido: a nomenclatura agora é a da diretriz.
drop view if exists public.v_livros;
drop view if exists public.v_versiculos;
drop view if exists public.v_favoritos;
drop view if exists public.v_referencias;
drop view if exists public.v_textus_receptus;

-- Conferência rápida da nomenclatura final:
-- select table_name, column_name from information_schema.columns
--  where table_schema='public' and table_name in ('livros','versiculos','referencias','textus_receptus')
--  order by table_name, ordinal_position;
