-- ============================================================================
--  MIGRATION 2026-10-24 · PORTARIA: guia anônima não repete pedido/aviso
--
--  Problema: a guia anônima não conserva o UUID do aparelho. Cada abertura
--  parecia um aparelho novo, criava outro `acessos` PENDENTE e disparava outro
--  Web Push — a fila e as notificações acumulavam.
--
--  Correção:
--   • `rpc_gate_verificar` reaproveita um pedido PENDENTE do mesmo IP +
--     User-Agent criado nos últimos 30 minutos. O app adota o `device`
--     devolvido, então as abas passam a compartilhar o MESMO pedido.
--   • Um pedido já LIBERADO ou BLOQUEADO nunca é reaproveitado: continua
--     valendo a regra de um registro por aparelho (migration 20260929_11).
--   • O trigger de notificação tem um intervalo mínimo de 10 minutos por
--     IP + User-Agent (`gate_avisos`), para não empilhar pushes em rajada.
--   • O painel ganha “Limpar repetidos”: remove os pendentes duplicados,
--     mantendo o mais recente de cada IP + User-Agent. É uma ação do dono;
--     nenhum aparelho é apagado automaticamente.
--
--  Trade-off explícito: duas pessoas atrás do mesmo IP com o MESMO User-Agent
--  (mesmo navegador/versão) podem compartilhar um pedido pendente. É um gate
--  social; a aprovação continua sendo do dono. Pedidos já decididos não são
--  compartilhados.
--
--  Idempotente. Aplicar:
--    npm run db:migrar -- --arquivo=20261024_05_gate_pedidos_repetidos.sql
-- ============================================================================

-- ------------------------------------------------------------- anti-rajada ---
create table if not exists public.gate_avisos (
  chave           text primary key,
  ultimo_aviso_em timestamptz not null default now()
);

alter table public.gate_avisos enable row level security;
revoke all on table public.gate_avisos from public, anon, authenticated;
grant all on table public.gate_avisos to service_role;

-- Busca do pedido pendente por IP + navegador.
create index if not exists idx_acessos_pendente_ip_ua
  on public.acessos (ip_atual, (coalesce(user_agent, '')))
  where status = 'pendente';

-- O trigger só avisa uma vez por IP + User-Agent a cada 10 minutos.
create or replace function public.gate_trigger_novo_acesso()
returns trigger
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_chave text;
  v_enviar boolean := false;
begin
  if public.gate_eh_robo(new.user_agent, new.ip_atual) then
    return new;
  end if;

  -- Sem IP/UA confiável, mantém o aviso normal (não dá para agrupar).
  if nullif(trim(coalesce(new.ip_atual, '')), '') is null
     or nullif(trim(coalesce(new.user_agent, '')), '') is null then
    perform public.gate_push(
      'Bíblia ARC — pedido de acesso',
      'Aparelho novo pedindo acesso: ' || coalesce(new.modelo, 'não identificado')
        || coalesce(' · IP ' || new.ip_atual, '')
    );
    return new;
  end if;

  v_chave := encode(digest(new.ip_atual || '|' || new.user_agent, 'sha256'), 'hex');

  insert into public.gate_avisos (chave, ultimo_aviso_em)
  values (v_chave, now())
  on conflict (chave) do update
    set ultimo_aviso_em = now()
    where public.gate_avisos.ultimo_aviso_em <= now() - interval '10 minutes'
  returning true into v_enviar;

  if coalesce(v_enviar, false) then
    perform public.gate_push(
      'Bíblia ARC — pedido de acesso',
      'Aparelho novo pedindo acesso: ' || coalesce(new.modelo, 'não identificado')
        || coalesce(' · IP ' || new.ip_atual, '')
    );
  end if;

  return new;
end $$;

-- --------------------------------------------------- verificar/reaproveitar ---
create or replace function public.rpc_gate_verificar(
  p_device text default null,
  p_modelo text default null,
  p_user_agent text default null,
  p_local text default null
)
returns table (
  status text,
  device text,
  ip text,
  modelo text,
  local text,
  criado_em timestamptz,
  atualizado_em timestamptz,
  acessos bigint,
  ultimo_acesso timestamptz
)
language plpgsql security definer set search_path = public
as $$
#variable_conflict use_column
declare
  v_ip text;
  v_device text;
  v_ua text;
  v_existente text;
begin
  v_ip := trim(coalesce(split_part(
    (nullif(current_setting('request.headers', true), ''))::json ->> 'x-forwarded-for',
    ',', 1), ''));
  if v_ip = '' then v_ip := 'desconhecido'; end if;

  v_device := nullif(trim(coalesce(p_device, '')), '');
  if v_device is null then
    -- aparelho sem UUID (ex.: chamada manual): identifica pelo IP
    v_device := 'ip:' || v_ip;
  end if;

  v_ua := nullif(trim(coalesce(p_user_agent, '')), '');

  -- Crawler: bloqueia e NÃO cria registro. Sem insert não há trigger/push.
  if public.gate_eh_robo(p_user_agent, v_ip) then
    return query
      select 'bloqueado'::text, v_device, v_ip, null::text, null::text,
             now(), now(), 0::bigint, null::timestamptz;
    return;
  end if;

  -- Guia anônima: o UUID some, mas IP + User-Agent continuam iguais. Se já
  -- existe um pedido PENDENTE recente, usa o MESMO device em vez de criar
  -- outro. O advisory lock evita duas abas criarem um pedido cada uma.
  if v_ua is not null and v_ip <> 'desconhecido' then
    perform pg_advisory_xact_lock(hashtextextended(v_ip || '|' || v_ua, 0));
    if not exists (select 1 from public.acessos a where a.device = v_device) then
      select a.device into v_existente
        from public.acessos a
       where a.status = 'pendente'
         and a.ip_atual = v_ip
         and coalesce(a.user_agent, '') = v_ua
         and a.criado_em > now() - interval '30 minutes'
       order by a.criado_em desc
       limit 1;
      if v_existente is not null then
        v_device := v_existente;
      end if;
    end if;
  end if;

  -- UM registro por APARELHO — a chave é o UUID, não o IP.
  insert into public.acessos (device, ip_atual, ip_primeiro, modelo, local, user_agent)
  values (v_device, v_ip, v_ip, nullif(p_modelo, ''), nullif(p_local, ''), v_ua)
  on conflict (device) do update
    set ip_atual       = v_ip,
        -- o dado mais novo vence: é ele que traz o modelo real do aparelho
        modelo         = coalesce(excluded.modelo, public.acessos.modelo),
        local          = coalesce(excluded.local, public.acessos.local),
        user_agent     = coalesce(excluded.user_agent, public.acessos.user_agent),
        tentativas     = public.acessos.tentativas + 1,
        atualizado_em  = now(),
        acessos        = public.acessos.acessos
                         + case when public.acessos.status = 'permitido' then 1 else 0 end,
        ultimo_acesso  = case when public.acessos.status = 'permitido'
                              then now() else public.acessos.ultimo_acesso end;

  return query
    select a.status, a.device, a.ip_atual, a.modelo, a.local, a.criado_em, a.atualizado_em,
           a.acessos, a.ultimo_acesso
      from public.acessos a
     where a.device = v_device;
end $$;

grant execute on function public.rpc_gate_verificar(text, text, text, text) to anon;

-- ----------------------------------------------------- limpar repetidos ------
-- Ação do painel: mantém o pedido mais recente de cada IP + User-Agent e
-- remove os PENDENTES duplicados. Pedidos liberados/bloqueados não são tocados.
create or replace function public.rpc_gate_limpar_repetidos(p_token text)
returns integer
language plpgsql security definer set search_path = public, extensions
as $$
declare
  apagados integer;
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido' using errcode = '28000';
  end if;

  with ranking as (
    select a.device,
           row_number() over (
             partition by a.ip_atual, coalesce(a.user_agent, '')
             order by a.criado_em desc
           ) as posicao,
           count(*) over (
             partition by a.ip_atual, coalesce(a.user_agent, '')
           ) as total
      from public.acessos a
     where a.status = 'pendente'
  )
  delete from public.acessos a
   using ranking r
   where a.device = r.device
     and r.total > 1
     and r.posicao > 1;

  get diagnostics apagados = row_count;
  return apagados;
end $$;

grant execute on function public.rpc_gate_limpar_repetidos(text) to anon;

notify pgrst, 'reload schema';
