-- ============================================================================
--  MIGRATION 2026-09-29 · PORTARIA: 1 registro por IP + modelo + localização
--
--  • A solicitação passa a ser UMA por IP: se o aparelho já tem registro (UUID),
--    ele é mantido (mesmo trocando de IP); se o IP já é conhecido, o registro
--    existente é reaproveitado em vez de criar outro — com o status que já tem
--    (permitir/bloquear continua valendo para aquele IP).
--  • `modelo`: o app passa a pedir o modelo REAL ao navegador (Client Hints,
--    como as redes sociais fazem) e o valor mais novo vence (antes o registro
--    ficava preso em “K”, o placeholder que o Chrome manda no User-Agent).
--  • `local`: cidade/região aproximada (o app consulta uma API gratuita pelo
--    próprio IP e envia junto) — opcional; sem ela, nada quebra.
--  • Registros duplicados do MESMO IP são juntados (o status mais permissivo
--    vence: permitido > pendente > bloqueado).
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

alter table public.acessos add column if not exists local text;

-- ---------------------------------------------------- 1 registro por IP (junta)
drop table if exists _gate_merge;
create temp table _gate_merge as
select ip_atual,
       (array_agg(device order by case status when 'permitido' then 0 when 'pendente' then 1 else 2 end,
                  atualizado_em desc))[1] as manter,
       (array_agg(status order by case status when 'permitido' then 0 when 'pendente' then 1 else 2 end))[1] as melhor_status,
       (array_agg(modelo order by atualizado_em desc) filter (where modelo is not null))[1] as modelo,
       (array_agg(local order by atualizado_em desc) filter (where local is not null))[1] as local,
       min(criado_em) as criado_em,
       max(tentativas) as tentativas,
       max(acessos) as acessos,
       max(ultimo_acesso) as ultimo_acesso,
       count(*) as quantos
  from public.acessos
 group by ip_atual;

update public.acessos a
   set status = m.melhor_status,
       modelo = coalesce(m.modelo, a.modelo),
       local = coalesce(m.local, a.local),
       criado_em = m.criado_em,
       tentativas = m.tentativas,
       acessos = m.acessos,
       ultimo_acesso = m.ultimo_acesso
  from _gate_merge m
 where a.device = m.manter
   and m.quantos > 1;

delete from public.acessos a
 using _gate_merge m
 where a.ip_atual = m.ip_atual
   and a.device <> m.manter
   and m.quantos > 1;

drop table if exists _gate_merge;

-- ------------------------------------------------------------------- verificar
drop function if exists public.rpc_gate_verificar(text, text, text);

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
  v_alvo text;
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

  -- 1º) mesmo aparelho (UUID)? mantém o registro dele, mesmo com IP novo.
  select a.device into v_alvo from public.acessos a where a.device = v_device limit 1;

  -- 2º) IP já conhecido? reaproveita o registro (a chave passa para este aparelho).
  if v_alvo is null then
    select a.device into v_alvo
      from public.acessos a
     where a.ip_atual = v_ip
     order by a.atualizado_em desc
     limit 1;
    if v_alvo is not null then
      update public.acessos a set device = v_device where a.device = v_alvo;
      v_alvo := v_device;
    end if;
  end if;

  insert into public.acessos (device, ip_atual, ip_primeiro, modelo, local, user_agent)
  values (v_device, v_ip, v_ip, nullif(p_modelo, ''), nullif(p_local, ''), nullif(p_user_agent, ''))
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

-- --------------------------------------------------------------------- listar
drop function if exists public.rpc_gate_listar(text);

create or replace function public.rpc_gate_listar(p_token text)
returns table (
  device text,
  ip_atual text,
  ip_primeiro text,
  modelo text,
  local text,
  status text,
  tentativas integer,
  acessos bigint,
  criado_em timestamptz,
  atualizado_em timestamptz,
  ultimo_acesso timestamptz
)
language plpgsql security definer set search_path = public
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido' using errcode = '28000';
  end if;
  return query
    select a.device, a.ip_atual, a.ip_primeiro, a.modelo, a.local, a.status, a.tentativas,
           a.acessos, a.criado_em, a.atualizado_em, a.ultimo_acesso
      from public.acessos a
     order by (a.status = 'pendente') desc, a.atualizado_em desc;
end $$;

grant execute on function public.rpc_gate_listar(text) to anon;
