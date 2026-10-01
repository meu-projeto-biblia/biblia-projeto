-- ============================================================================
--  MIGRATION 2026-09-29 · PORTARIA POR APARELHO (fim da “herança pelo IP”)
--
--  O que muda e por quê:
--   • Antes: aparelho NOVO com IP já conhecido “reaproveitava” o registro
--     existente — e, junto com ele, o status. Na prática, um segundo celular na
--     mesma rede entrava LIBERADO sem ninguém aprovar (e o painel ficava com o
--     IP repetido em dois registros).
--   • Agora: a identidade é o APARELHO (UUID do navegador/app). Cada aparelho
--     tem o seu registro e o seu status — aparelho novo nasce ‘pendente’ e
--     espera aprovação no painel, mesmo estando no IP de um já liberado.
--   • O IP continua sendo gravado (aparece no painel e ajuda a identificar),
--     só não concede mais acesso.
--   • O MESMO aparelho trocando de IP continua com UM registro só (sem duplicar).
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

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

  -- UM registro por APARELHO — a chave é o UUID, não o IP.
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
