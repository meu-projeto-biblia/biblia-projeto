-- ============================================================================
--  MIGRATION 2026-10-24 · PERFIL ÚNICO, LIMPEZA EM 3 MESES E AVISO ANTES
--
--  Substitui a regra de 30 dias da migration 20261024_03.
--
--  Regras novas:
--    • cada PERFIL tem UM código, imutável: `codigos_acesso.user_id` é único;
--      perder o código é perder a recuperação daquele perfil (o servidor não
--      guarda o código, só o hash SHA-256);
--    • todo uso válido do código renova `perfis.ultimo_acesso` e cancela o
--      aviso pendente;
--    • depois de 75 dias sem acesso, o perfil entra na janela de aviso. Quem
--      ativou “Avisar antes de apagar” recebe Web Push; quem abrir o app antes
--      dos 3 meses mantém o perfil;
--    • depois de 3 meses sem acesso, a limpeza diária apaga o progresso,
--      favoritos, Palavras, inscrições e o código daquele perfil. Se o perfil
--      tem inscrição de aviso, a exclusão só acontece depois de um envio
--      bem-sucedido (`perfis.aviso_em`); sem inscrição, não há como avisar.
--
--  A limpeza roda pelo GitHub Actions (gratuito), usando as RPCs fechadas
--  `rpc_limpeza_avisar`, `rpc_limpeza_marcar_aviso` e `rpc_limpeza_executar`.
--  O app não pode apagar perfil de ninguém: só o `service_role` executa.
--
--  Idempotente. Aplicar:  npm run db:migrar -- --arquivo=20261024_04_limpeza_perfis.sql
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1) Um código por perfil
--    Antes de criar a constraint, mantém o código usado mais recentemente.
--    (O caso normal já tem um; isso só resolve duplicatas de versões antigas.)
-- ---------------------------------------------------------------------------
with ranking as (
  select id,
         row_number() over (
           partition by user_id
           order by ultimo_acesso desc, criado_em desc, id desc
         ) as posicao
    from public.codigos_acesso
)
delete from public.codigos_acesso c
 using ranking r
 where c.id = r.id
   and r.posicao > 1;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'codigos_acesso_um_por_perfil'
       and conrelid = 'public.codigos_acesso'::regclass
  ) then
    alter table public.codigos_acesso
      add constraint codigos_acesso_um_por_perfil unique (user_id);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2) Registro do perfil: último acesso, aviso enviado e datas de controle
-- ---------------------------------------------------------------------------
create table if not exists public.perfis (
  user_id        uuid primary key,
  criado_em      timestamptz not null default now(),
  ultimo_acesso  timestamptz not null default now(),
  aviso_em       timestamptz,                 -- quando o push de aviso saiu
  atualizado_em  timestamptz not null default now()
);

create index if not exists idx_perfis_ultimo_acesso
  on public.perfis (ultimo_acesso);
create index if not exists idx_perfis_aviso
  on public.perfis (aviso_em);

alter table public.perfis enable row level security;
revoke all on table public.perfis from public, anon, authenticated;
grant all on table public.perfis to service_role;

-- Preenche perfis que já existem em códigos e/ou dados. Perfis sem código
-- também entram: são dados órfãos que a limpeza de 3 meses pode remover.
insert into public.perfis (user_id, criado_em, ultimo_acesso, atualizado_em)
select user_id,
       min(criado) as criado,
       max(ultimo) as ultimo,
       now()
  from (
    select user_id, criado_em as criado, ultimo_acesso as ultimo
      from public.codigos_acesso
    union all
    select user_id, criado_em, atualizado_em
      from public.favoritos
    union all
    select user_id, criado_em, criado_em
      from public.palavras
    union all
    select user_id, atualizado_em, atualizado_em
      from public.progresso_leitura
  ) d
 group by user_id
on conflict (user_id) do update
  set ultimo_acesso = greatest(public.perfis.ultimo_acesso, excluded.ultimo_acesso),
      criado_em = least(public.perfis.criado_em, excluded.criado_em),
      atualizado_em = now();

-- ---------------------------------------------------------------------------
-- 3) Inscrições de aviso por PERFIL (não são as inscrições do dono/painel)
--    Uma linha por aparelho. O endpoint é único do navegador; se o mesmo
--    aparelho trocar de perfil, a inscrição passa para o novo user_id.
-- ---------------------------------------------------------------------------
create table if not exists public.avisos_inscricoes (
  device       text primary key,
  user_id      uuid not null,
  endpoint     text not null,
  p256dh       text not null,
  auth         text not null,
  modelo       text,
  plataforma   text,
  criado_em    timestamptz not null default now(),
  ultimo_envio timestamptz,
  ultimo_ok    boolean,
  falhas       integer not null default 0
);

create index if not exists idx_avisos_inscricoes_user
  on public.avisos_inscricoes (user_id);

alter table public.avisos_inscricoes enable row level security;
revoke all on table public.avisos_inscricoes from public, anon, authenticated;
grant all on table public.avisos_inscricoes to service_role;

-- ---------------------------------------------------------------------------
-- 4) Helpers internos
-- ---------------------------------------------------------------------------
create or replace function public.perfil_tocar(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_user_id is null then
    return;
  end if;
  insert into public.perfis (user_id, criado_em, ultimo_acesso, atualizado_em)
  values (p_user_id, now(), now(), now())
  on conflict (user_id) do update
    set ultimo_acesso = now(),
        aviso_em = null,
        atualizado_em = now();
end $$;

revoke all on function public.perfil_tocar(uuid) from public, anon, authenticated;

-- Apaga TUDO que pertence ao perfil. Devolve as contagens para o log da
-- limpeza. Não apaga `acessos` (o aparelho continua aprovado e pode criar um
-- perfil novo) nem `push_inscricoes` (essas são as notificações do dono).
drop function if exists public.perfil_excluir(uuid);
create function public.perfil_excluir(p_user_id uuid)
returns table (
  perfil integer,
  codigos integer,
  favoritos integer,
  palavras integer,
  progresso integer,
  inscricoes integer
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  return query
  with
    a as (delete from public.avisos_inscricoes i where i.user_id = p_user_id returning 1),
    c as (delete from public.codigos_acesso c where c.user_id = p_user_id returning 1),
    f as (delete from public.favoritos f where f.user_id = p_user_id returning 1),
    p as (delete from public.palavras p where p.user_id = p_user_id returning 1),
    r as (delete from public.progresso_leitura r where r.user_id = p_user_id returning 1),
    pe as (delete from public.perfis pe where pe.user_id = p_user_id returning 1)
  select (select count(*)::integer from pe),
         (select count(*)::integer from c),
         (select count(*)::integer from f),
         (select count(*)::integer from p),
         (select count(*)::integer from r),
         (select count(*)::integer from a);
end $$;

revoke all on function public.perfil_excluir(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5) Criar o código ÚNICO do perfil (aparelho já liberado)
--    Se o perfil já tem código, devolve `codigo_existente` — nunca cria outro.
--    Se o perfil ficou 3 meses inativo, apaga os dados antigos e começa um
--    perfil novo (com um código novo) na mesma identidade local.
-- ---------------------------------------------------------------------------
create or replace function public.rpc_codigo_criar(
  p_device text,
  p_user_id uuid,
  p_modelo text default null
)
returns table (
  ok boolean,
  codigo text,
  criado_em timestamptz,
  ultimo_acesso timestamptz,
  motivo text
)
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_device text;
  v_status text;
  v_codigo text;
  v_id uuid;
  v_criado timestamptz;
  v_ultimo timestamptz;
  v_perfil_ultimo timestamptz;
begin
  v_device := nullif(trim(coalesce(p_device, '')), '');
  if v_device is null or p_user_id is null then
    return query select false, null::text, null::timestamptz, null::timestamptz, 'dados_invalidos'::text;
    return;
  end if;

  select a.status into v_status
    from public.acessos a
   where a.device = v_device;
  if v_status is distinct from 'permitido' then
    return query select false, null::text, null::timestamptz, null::timestamptz, 'sem_acesso'::text;
    return;
  end if;

  -- Perfil vencido: a limpeza diária deveria ter passado, mas se ela ainda
  -- não rodou, este é o momento seguro de limpar antes de gerar o novo código.
  select p.ultimo_acesso into v_perfil_ultimo
    from public.perfis p
   where p.user_id = p_user_id
   for update;
  if v_perfil_ultimo is null then
    select max(c.ultimo_acesso) into v_perfil_ultimo
      from public.codigos_acesso c
     where c.user_id = p_user_id;
  end if;
  if v_perfil_ultimo is not null
     and v_perfil_ultimo <= now() - interval '3 months' then
    perform count(*) from public.perfil_excluir(p_user_id);
  end if;

  -- Um perfil = um código. Se já existe, o app orienta a usar o código salvo.
  if exists (select 1 from public.codigos_acesso c where c.user_id = p_user_id) then
    return query select false, null::text, null::timestamptz, null::timestamptz, 'codigo_existente'::text;
    return;
  end if;

  v_codigo := public.gerar_codigo_acesso();
  begin
    insert into public.codigos_acesso
      (codigo_hash, user_id, device_criador, ultimo_device, modelo, criado_em, ultimo_acesso)
    values
      (encode(digest(replace(v_codigo, '-', ''), 'sha256'), 'hex'),
       p_user_id, v_device, v_device, nullif(p_modelo, ''), now(), now())
    returning id, criado_em, ultimo_acesso into v_id, v_criado, v_ultimo;
  exception when unique_violation then
    -- Duas abas tentaram criar ao mesmo tempo: a primeira venceu.
    return query select false, null::text, null::timestamptz, null::timestamptz, 'codigo_existente'::text;
    return;
  end;

  perform public.perfil_tocar(p_user_id);
  return query select true, v_codigo, v_criado, now(), null::text;
end $$;

-- ---------------------------------------------------------------------------
-- 6) Usar o código: renova o perfil, libera o aparelho e barra bloqueado
-- ---------------------------------------------------------------------------
create or replace function public.rpc_codigo_usar(
  p_codigo text,
  p_device text,
  p_modelo text default null,
  p_user_agent text default null,
  p_local text default null
)
returns table (
  ok boolean,
  motivo text,
  user_id uuid,
  criado_em timestamptz,
  ultimo_acesso timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_ip text;
  v_device text;
  v_hash text;
  v_id uuid;
  v_user uuid;
  v_criado timestamptz;
  v_ultimo timestamptz;
  v_status text;
begin
  v_device := nullif(trim(coalesce(p_device, '')), '');
  if v_device is null then
    return query select false, 'dados_invalidos'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;

  v_hash := encode(digest(public.codigo_normalizar(p_codigo), 'sha256'), 'hex');

  select c.id, c.user_id, c.criado_em
    into v_id, v_user, v_criado
    from public.codigos_acesso c
   where c.codigo_hash = v_hash;

  if v_id is null then
    return query select false, 'invalido'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- O prazo é do perfil: qualquer código válido renova o mesmo user_id.
  -- O FOR UPDATE evita a corrida com a limpeza diária: ou o acesso renova
  -- primeiro (e a limpeza pula o perfil), ou a limpeza apaga primeiro (e o
  -- código deixa de existir, retornando `expirado`).
  select p.ultimo_acesso into v_ultimo
    from public.perfis p
   where p.user_id = v_user
   for update;
  if v_ultimo is null then
    select max(c.ultimo_acesso) into v_ultimo
      from public.codigos_acesso c
     where c.user_id = v_user;
  end if;

  if v_ultimo is null or v_ultimo <= now() - interval '3 months' then
    return query select false, 'expirado'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;

  select a.status into v_status
    from public.acessos a
   where a.device = v_device;
  if v_status = 'bloqueado' then
    return query select false, 'bloqueado'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;

  v_ip := trim(coalesce(split_part(
    (nullif(current_setting('request.headers', true), ''))::json ->> 'x-forwarded-for',
    ',', 1), ''));
  if v_ip = '' then v_ip := 'desconhecido'; end if;

  update public.codigos_acesso c
     set ultimo_acesso = now(),
         ultimo_device = v_device,
         modelo = coalesce(nullif(p_modelo, ''), c.modelo)
   where c.id = v_id;

  perform public.perfil_tocar(v_user);

  insert into public.acessos
    (device, ip_atual, ip_primeiro, modelo, local, user_agent, status, acessos, ultimo_acesso)
  values
    (v_device, v_ip, v_ip, nullif(p_modelo, ''), nullif(p_local, ''),
     nullif(p_user_agent, ''), 'permitido', 1, now())
  on conflict (device) do update
    set ip_atual      = excluded.ip_atual,
        modelo        = coalesce(excluded.modelo, public.acessos.modelo),
        local         = coalesce(excluded.local, public.acessos.local),
        user_agent    = coalesce(excluded.user_agent, public.acessos.user_agent),
        status        = case when public.acessos.status = 'bloqueado'
                             then 'bloqueado' else 'permitido' end,
        tentativas    = public.acessos.tentativas + 1,
        acessos       = public.acessos.acessos + 1,
        atualizado_em = now(),
        ultimo_acesso = now();

  return query select true, null::text, v_user, v_criado, now();
end $$;

-- ---------------------------------------------------------------------------
-- 7) Avisos do perfil (Web Push opt-in) — o app usa o próprio código
-- ---------------------------------------------------------------------------
drop function if exists public.rpc_aviso_config();
create function public.rpc_aviso_config()
returns table (publica text, ativo boolean)
language sql
security definer
set search_path = public, extensions
as $$
  select (select valor from public.gate_config where chave = 'vapid_public'),
         coalesce((select valor from public.gate_config where chave = 'push_ativo') = 'sim', false);
$$;

drop function if exists public.rpc_aviso_estado(text, text);
create function public.rpc_aviso_estado(p_codigo text, p_device text)
returns table (
  ativo boolean,
  aviso_em timestamptz,
  dias_restantes integer,
  ultimo_acesso timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_hash text;
  v_user uuid;
  v_ultimo timestamptz;
  v_aviso timestamptz;
  v_device text;
begin
  v_device := nullif(trim(coalesce(p_device, '')), '');
  v_hash := encode(digest(public.codigo_normalizar(p_codigo), 'sha256'), 'hex');
  select c.user_id into v_user
    from public.codigos_acesso c
   where c.codigo_hash = v_hash;
  if v_user is null then
    return query select false, null::timestamptz, 0, null::timestamptz;
    return;
  end if;

  select p.ultimo_acesso, p.aviso_em into v_ultimo, v_aviso
    from public.perfis p
   where p.user_id = v_user;

  return query
  select exists (
           select 1 from public.avisos_inscricoes i
            where i.user_id = v_user and i.device = v_device
         ),
         v_aviso,
         greatest(0, ceil(extract(epoch from (
           coalesce(v_ultimo, now()) + interval '3 months' - now()
         )) / 86400))::integer,
         v_ultimo;
end $$;

drop function if exists public.rpc_aviso_inscrever(text, text, text, text, text, text, text);
create function public.rpc_aviso_inscrever(
  p_codigo text,
  p_device text,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_modelo text default null,
  p_plataforma text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_hash text;
  v_user uuid;
  v_ultimo timestamptz;
  v_device text;
  v_status text;
begin
  v_device := nullif(trim(coalesce(p_device, '')), '');
  if v_device is null
     or nullif(trim(coalesce(p_endpoint, '')), '') is null
     or nullif(trim(coalesce(p_p256dh, '')), '') is null
     or nullif(trim(coalesce(p_auth, '')), '') is null then
    return false;
  end if;

  -- Só aparelho liberado pode inscrever/receber aviso. Em especial, aparelho
  -- bloqueado não pode usar a inscrição para renovar o perfil.
  select a.status into v_status
    from public.acessos a
   where a.device = v_device;
  if v_status is distinct from 'permitido' then
    return false;
  end if;

  v_hash := encode(digest(public.codigo_normalizar(p_codigo), 'sha256'), 'hex');
  select c.user_id into v_user
    from public.codigos_acesso c
   where c.codigo_hash = v_hash;
  if v_user is null then
    return false;
  end if;

  select p.ultimo_acesso into v_ultimo
    from public.perfis p
   where p.user_id = v_user;
  if v_ultimo is not null
     and v_ultimo <= now() - interval '3 months' then
    return false;
  end if;

  insert into public.avisos_inscricoes
    (device, user_id, endpoint, p256dh, auth, modelo, plataforma)
  values
    (v_device, v_user, p_endpoint, p_p256dh, p_auth,
     left(coalesce(p_modelo, ''), 80), left(coalesce(p_plataforma, ''), 40))
  on conflict (device) do update
    set user_id = excluded.user_id,
        endpoint = excluded.endpoint,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        modelo = excluded.modelo,
        plataforma = excluded.plataforma,
        criado_em = now(),
        falhas = 0;

  perform public.perfil_tocar(v_user);
  return true;
end $$;

drop function if exists public.rpc_aviso_remover(text, text);
create function public.rpc_aviso_remover(p_codigo text, p_device text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_hash text;
  v_user uuid;
  v_device text;
begin
  v_device := nullif(trim(coalesce(p_device, '')), '');
  if v_device is null then
    return false;
  end if;
  v_hash := encode(digest(public.codigo_normalizar(p_codigo), 'sha256'), 'hex');
  select c.user_id into v_user
    from public.codigos_acesso c
   where c.codigo_hash = v_hash;
  if v_user is null then
    return false;
  end if;
  delete from public.avisos_inscricoes i
   where i.user_id = v_user and i.device = v_device;
  -- Desligar o aviso não é “usar o perfil”: não renova o prazo de limpeza.
  return true;
end $$;

-- ---------------------------------------------------------------------------
-- 8) Limpeza e aviso (somente service_role / GitHub Actions)
-- ---------------------------------------------------------------------------
drop function if exists public.rpc_limpeza_avisar();
create function public.rpc_limpeza_avisar()
returns table (
  user_id uuid,
  device text,
  endpoint text,
  p256dh text,
  auth text,
  dias_restantes integer
)
language sql
security definer
set search_path = public, extensions
as $$
  select p.user_id,
         i.device,
         i.endpoint,
         i.p256dh,
         i.auth,
         greatest(0, ceil(extract(epoch from (
           p.ultimo_acesso + interval '3 months' - now()
         )) / 86400))::integer
    from public.perfis p
    join public.avisos_inscricoes i on i.user_id = p.user_id
   where p.aviso_em is null
     and p.ultimo_acesso <= now() - interval '75 days'
   order by p.ultimo_acesso
   limit 500;
$$;

drop function if exists public.rpc_limpeza_marcar_aviso(uuid);
create function public.rpc_limpeza_marcar_aviso(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_user_id is null then
    return false;
  end if;
  update public.perfis p
     set aviso_em = now(),
         atualizado_em = now()
   where p.user_id = p_user_id
     and p.aviso_em is null
     and p.ultimo_acesso <= now() - interval '75 days';
  return found;
end $$;

drop function if exists public.rpc_limpeza_executar();
create function public.rpc_limpeza_executar()
returns table (
  perfis_excluidos integer,
  codigos_excluidos integer,
  favoritos_excluidos integer,
  palavras_excluidas integer,
  progresso_excluido integer,
  inscricoes_excluidas integer
)
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  r record;
  v_perfil integer;
  v_codigos integer;
  v_favoritos integer;
  v_palavras integer;
  v_progresso integer;
  v_inscricoes integer;
  t_perfil integer := 0;
  t_codigos integer := 0;
  t_favoritos integer := 0;
  t_palavras integer := 0;
  t_progresso integer := 0;
  t_inscricoes integer := 0;
begin
  for r in
    select p.user_id
      from public.perfis p
     where p.ultimo_acesso <= now() - interval '3 months'
       and (
         (p.aviso_em is not null and p.aviso_em <= now() - interval '1 day')
         or not exists (
           select 1 from public.avisos_inscricoes i where i.user_id = p.user_id
         )
       )
     for update skip locked
  loop
    select * into v_perfil, v_codigos, v_favoritos, v_palavras, v_progresso, v_inscricoes
      from public.perfil_excluir(r.user_id);
    t_perfil := t_perfil + coalesce(v_perfil, 0);
    t_codigos := t_codigos + coalesce(v_codigos, 0);
    t_favoritos := t_favoritos + coalesce(v_favoritos, 0);
    t_palavras := t_palavras + coalesce(v_palavras, 0);
    t_progresso := t_progresso + coalesce(v_progresso, 0);
    t_inscricoes := t_inscricoes + coalesce(v_inscricoes, 0);
  end loop;

  return query select t_perfil, t_codigos, t_favoritos, t_palavras, t_progresso, t_inscricoes;
end $$;

-- ---------------------------------------------------------------------------
-- 9) Permissões
-- ---------------------------------------------------------------------------
revoke all on function public.codigo_normalizar(text) from public, anon, authenticated;
revoke all on function public.gerar_codigo_acesso() from public, anon, authenticated;
revoke all on function public.rpc_codigo_criar(text, uuid, text) from public, anon, authenticated;
revoke all on function public.rpc_codigo_usar(text, text, text, text, text) from public, anon, authenticated;

grant execute on function public.rpc_codigo_criar(text, uuid, text) to anon, authenticated;
grant execute on function public.rpc_codigo_usar(text, text, text, text, text) to anon, authenticated;

revoke all on function public.rpc_aviso_config() from public, anon, authenticated;
revoke all on function public.rpc_aviso_estado(text, text) from public, anon, authenticated;
revoke all on function public.rpc_aviso_inscrever(text, text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.rpc_aviso_remover(text, text) from public, anon, authenticated;

grant execute on function public.rpc_aviso_config() to anon, authenticated;
grant execute on function public.rpc_aviso_estado(text, text) to anon, authenticated;
grant execute on function public.rpc_aviso_inscrever(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.rpc_aviso_remover(text, text) to anon, authenticated;

revoke all on function public.rpc_limpeza_avisar() from public, anon, authenticated;
revoke all on function public.rpc_limpeza_marcar_aviso(uuid) from public, anon, authenticated;
revoke all on function public.rpc_limpeza_executar() from public, anon, authenticated;

grant execute on function public.rpc_limpeza_avisar() to service_role;
grant execute on function public.rpc_limpeza_marcar_aviso(uuid) to service_role;
grant execute on function public.rpc_limpeza_executar() to service_role;

notify pgrst, 'reload schema';

commit;
