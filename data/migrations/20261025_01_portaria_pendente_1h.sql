-- ============================================================================
--  MIGRATION 2026-10-25 · PORTARIA: pedido pendente vale 1 hora
--
--  Regra pedida pelo dono: se o pedido de acesso NÃO for aceito em 1 hora,
--  ele desaparece. Depois disso, só um novo pedido (nova abertura/tentativa)
--  volta para a fila.
--
--  Como fica:
--   • `rpc_gate_expirar_pendentes()` apaga os `acessos` PENDENTES com
--     `criado_em` há mais de 1 hora. É chamada:
--       - no início de `rpc_gate_verificar` (a limpeza acontece na hora em que
--         alguém abre o app);
--       - no painel (`rpc_gate_listar`, `rpc_gate_resumo`, `rpc_gate_definir`
--         e `rpc_gate_limpar_repetidos`);
--       - pelo workflow `.github/workflows/expirar-portaria.yml` a cada 15 min,
--         para o banco não guardar lixo quando ninguém abre o app.
--   • O reaproveitamento de guia anônima (IP + User-Agent) passa a valer
--     também por 1 hora, junto com a vida do pedido.
--   • "Voltar à fila" (`rpc_gate_definir(...,'pendente')`) reinicia o relógio
--     de 1 hora (`criado_em = now()`), em vez de deixar o pedido expirar na
--     mesma hora.
--   • O app (Gate.js) para de consultar sozinho quando o pedido completa 1h e
--     mostra "Pedido expirado"; o botão vira "Pedir acesso novamente".
--
--  Idempotente. Aplicar:
--    npm run db:migrar -- --arquivo=20261025_01_portaria_pendente_1h.sql
-- ============================================================================

-- Índice pequeno e parcial: só interessa o que está pendente.
create index if not exists idx_acessos_pendente_criado
  on public.acessos (criado_em)
  where status = 'pendente';

-- ------------------------------------------------------------- expiração -----
-- Interna/chamada pelo cron. O app não pode apagar a fila por conta própria.
create or replace function public.rpc_gate_expirar_pendentes()
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  apagados integer;
begin
  delete from public.acessos
   where status = 'pendente'
     and criado_em <= now() - interval '1 hour';
  get diagnostics apagados = row_count;
  return apagados;
end $$;

revoke execute on function public.rpc_gate_expirar_pendentes() from public, anon, authenticated;
grant execute on function public.rpc_gate_expirar_pendentes() to service_role;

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

  -- Pedido vencido não fica na fila nem é reaproveitado.
  perform public.rpc_gate_expirar_pendentes();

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
         and a.criado_em > now() - interval '1 hour'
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

-- --------------------------------------------------------------------- listar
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

  -- O painel nunca mostra pedido vencido: some antes de listar.
  perform public.rpc_gate_expirar_pendentes();

  return query
    select a.device, a.ip_atual, a.ip_primeiro, a.modelo, a.local, a.status, a.tentativas,
           a.acessos, a.criado_em, a.atualizado_em, a.ultimo_acesso
      from public.acessos a
     order by (a.status = 'pendente') desc, a.atualizado_em desc;
end $$;

grant execute on function public.rpc_gate_listar(text) to anon;

-- --------------------------------------------------------------- definir -----
create or replace function public.rpc_gate_definir(p_token text, p_device text, p_status text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_linhas integer;
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido' using errcode = '28000';
  end if;
  if p_status not in ('pendente', 'permitido', 'bloqueado') then
    raise exception 'status inválido' using errcode = '22023';
  end if;

  -- Se o pedido venceu enquanto o painel estava aberto, ele some e a ação
  -- abaixo não encontra mais o aparelho.
  perform public.rpc_gate_expirar_pendentes();

  update public.acessos
     set status = p_status,
         atualizado_em = now(),
         -- "Voltar à fila" começa uma nova janela de 1 hora.
         criado_em = case
                       when p_status = 'pendente'
                        and public.acessos.status <> 'pendente'
                       then now()
                       else public.acessos.criado_em
                     end
   where device = p_device;

  get diagnostics v_linhas = row_count;
  if v_linhas = 0 then
    raise exception 'pedido expirado ou aparelho não encontrado' using errcode = 'P0002';
  end if;
end $$;

grant execute on function public.rpc_gate_definir(text, text, text) to anon;

-- ---------------------------------------------------------------- resumo -----
create or replace function public.rpc_gate_resumo(p_token text, p_desde timestamptz default null)
returns table (pendentes bigint, novos bigint, permitidos bigint, bloqueados bigint)
language plpgsql security definer set search_path = public
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido' using errcode = '28000';
  end if;

  perform public.rpc_gate_expirar_pendentes();

  return query
    select (select count(*) from public.acessos where status = 'pendente'),
           (select count(*) from public.acessos
             where p_desde is not null and atualizado_em > p_desde),
           (select count(*) from public.acessos where status = 'permitido'),
           (select count(*) from public.acessos where status = 'bloqueado');
end $$;

grant execute on function public.rpc_gate_resumo(text, timestamptz) to anon;

-- ----------------------------------------------------- limpar repetidos ------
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

  perform public.rpc_gate_expirar_pendentes();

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

-- Limpeza imediata de qualquer pedido que já esteja vencido nesta aplicação.
delete from public.acessos
 where status = 'pendente'
   and criado_em <= now() - interval '1 hour';

notify pgrst, 'reload schema';
