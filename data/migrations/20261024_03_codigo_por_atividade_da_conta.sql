-- ============================================================================
--  MIGRATION 2026-10-24 · CÓDIGO SÓ EXPIRA COM A CONTA INATIVA
--
--  ⚠️ SUBSTITUÍDA pela migration 20261024_04_limpeza_perfis.sql: o prazo
--  passou a ser 3 meses, cada perfil tem UM código imutável e, ao vencer, o
--  perfil inteiro (não só o código) é apagado, com aviso opcional por push.
--  Este arquivo fica no histórico; o runner aplica o 04 depois dele.
--
--  Correção do prazo: o código NÃO tem validade própria. Todos os códigos de
--  um mesmo perfil continuam valendo enquanto a CONTA tiver algum acesso.
--  Só quando o perfil inteiro fica 30 dias sem usar nenhum código é que os
--  códigos daquele perfil são apagados (o progresso/favoritos/Palavras ficam).
--
--  Como funciona:
--    • qualquer uso de um código renova o último acesso de TODOS os códigos
--      daquele user_id;
--    • a criação de um código também conta como acesso e renova os demais;
--    • a limpeza é preguiçosa e apaga o perfil inativo inteiro, não apenas o
--      código que foi consultado;
--    • aparelho bloqueado continua barrado e não renova a conta.
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) Normaliza códigos antigos: cada perfil passa a compartilhar o seu maior
--    último acesso. Assim um código não vence enquanto outro mantém a conta
--    ativa (e quem ficou 30 dias sem nenhum acesso vence por inteiro).
-- ---------------------------------------------------------------------------
update public.codigos_acesso c
   set ultimo_acesso = u.ultimo
  from (
    select user_id, max(ultimo_acesso) as ultimo
      from public.codigos_acesso
     group by user_id
  ) u
 where c.user_id = u.user_id
   and c.ultimo_acesso < u.ultimo;

-- ---------------------------------------------------------------------------
-- 2) Criar código (renova todos os códigos do mesmo perfil)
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
begin
  v_device := nullif(trim(coalesce(p_device, '')), '');
  if v_device is null or p_user_id is null then
    return query select false, null::text, null::timestamptz, null::timestamptz, 'dados_invalidos'::text;
    return;
  end if;

  -- Criação só para aparelho aprovado: o código não pode ser um atalho para
  -- um aparelho ainda pendente criar identidade sem passar pela portaria.
  select a.status into v_status
    from public.acessos a
   where a.device = v_device;
  if v_status is distinct from 'permitido' then
    return query select false, null::text, null::timestamptz, null::timestamptz, 'sem_acesso'::text;
    return;
  end if;

  -- Remove apenas perfis que ficaram 30 dias SEM NENHUM acesso. Um código
  -- isolado velho não é apagado se outro código do mesmo perfil foi usado.
  delete from public.codigos_acesso c
   using (
     select user_id, max(ultimo_acesso) as ultimo
       from public.codigos_acesso
      group by user_id
   ) u
   where c.user_id = u.user_id
     and u.ultimo < now() - interval '30 days';

  v_codigo := public.gerar_codigo_acesso();
  insert into public.codigos_acesso
    (codigo_hash, user_id, device_criador, ultimo_device, modelo, criado_em, ultimo_acesso)
  values
    (encode(digest(replace(v_codigo, '-', ''), 'sha256'), 'hex'),
     p_user_id, v_device, v_device, nullif(p_modelo, ''), now(), now())
  returning id, criado_em, ultimo_acesso into v_id, v_criado, v_ultimo;

  -- Criar código é um acesso à conta: renova todos os códigos do perfil.
  update public.codigos_acesso c
     set ultimo_acesso = now()
   where c.user_id = p_user_id;

  return query select true, v_codigo, v_criado, now(), null::text;
end $$;

-- ---------------------------------------------------------------------------
-- 3) Usar código (renova o perfil inteiro; apaga o perfil só se ele ficou
--    30 dias sem nenhum acesso)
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
    -- Limpa perfis vencidos de forma preguiçosa (sem cron).
    delete from public.codigos_acesso c
     using (
       select user_id, max(ultimo_acesso) as ultimo
         from public.codigos_acesso
        group by user_id
     ) u
     where c.user_id = u.user_id
       and u.ultimo < now() - interval '30 days';
    return query select false, 'invalido'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- O prazo é da CONTA: vale o acesso mais recente entre todos os códigos
  -- daquele perfil. Um código sem uso individual continua válido se a conta
  -- estiver ativa em outro aparelho.
  select max(c.ultimo_acesso)
    into v_ultimo
    from public.codigos_acesso c
   where c.user_id = v_user;

  if v_ultimo is null or v_ultimo < now() - interval '30 days' then
    -- Perfil inteiro inativo: apaga todos os códigos dele. Os dados do perfil
    -- (progresso, favoritos e Palavras) NÃO são apagados.
    delete from public.codigos_acesso c where c.user_id = v_user;
    return query select false, 'expirado'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- Aparelho bloqueado no painel continua bloqueado: o código não fura block.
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

  -- Um uso renova TODOS os códigos do perfil. O aparelho/modelo do código
  -- usado é atualizado; os outros só renovam a data.
  update public.codigos_acesso c
     set ultimo_acesso = now(),
         ultimo_device = case when c.id = v_id then v_device else c.ultimo_device end,
         modelo = case when c.id = v_id
                       then coalesce(nullif(p_modelo, ''), c.modelo)
                       else c.modelo end
   where c.user_id = v_user;

  -- Mesmo caminho da portaria: este aparelho passa a “permitido”. Se já
  -- existir, o status pendente vira permitido; o bloqueado foi barrado acima.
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
-- 4) Permissões (as funções internas continuam fechadas)
-- ---------------------------------------------------------------------------
revoke all on function public.codigo_normalizar(text) from public, anon, authenticated;
revoke all on function public.gerar_codigo_acesso() from public, anon, authenticated;
revoke all on function public.rpc_codigo_criar(text, uuid, text) from public, anon, authenticated;
revoke all on function public.rpc_codigo_usar(text, text, text, text, text) from public, anon, authenticated;

grant execute on function public.rpc_codigo_criar(text, uuid, text) to anon, authenticated;
grant execute on function public.rpc_codigo_usar(text, text, text, text, text) to anon, authenticated;
