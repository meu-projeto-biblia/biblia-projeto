-- ============================================================================
--  MIGRATION 2026-10-24 · CÓDIGO ÚNICO POR APARELHO (login de recuperação)
--
--  O que entra:
--    • cada aparelho liberado ganha um código curto (ex.: “K7M4P-9QXR2”),
--      mostrado no cabeçalho do app;
--    • o código é uma CREDENCIAL: quem o digita em outro aparelho/aba anônima
--      recupera o mesmo user_id (favoritos, Palavras e progresso) e libera a
--      portaria daquele aparelho — sem depender de fingerprint;
--    • o código é guardado só como hash SHA-256 no servidor e expira após
--      30 dias SEM USO do próprio código (não é prazo fixo desde a criação);
--      ⚠️ O prazo foi corrigido pela migration 20261024_03 e depois pela
--      20261024_04: o perfil fica 3 meses sem acesso, tem UM código imutável
--      e, ao vencer, o perfil inteiro é apagado (com aviso opcional).
--    • a limpeza é preguiçosa: qualquer criação/uso de código remove os
--      vencidos. O código vencido já não abre nada, mesmo antes da limpeza.
--
--  Segurança: a tabela é fechada (RLS sem policies). Só as funções
--  SECURITY DEFINER acessam; o app nunca recebe o hash nem lista códigos.
--  Um aparelho BLOQUEADO no painel continua bloqueado: o código não fura block.
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) Progresso: lista de capítulos concluídos (para restaurar as marcações)
--    Antes só o NÚMERO de capítulos lidos subia; agora a lista também sobe.
-- ---------------------------------------------------------------------------
alter table public.progresso_leitura
  add column if not exists capitulos_concluidos jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'progresso_capitulos_concluidos_array'
       and conrelid = 'public.progresso_leitura'::regclass
  ) then
    alter table public.progresso_leitura
      add constraint progresso_capitulos_concluidos_array
      check (jsonb_typeof(capitulos_concluidos) = 'array');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2) Tabela de códigos (fechada para o cliente)
--    Um mesmo user_id pode ter mais de um código (ex.: aparelho trocado).
-- ---------------------------------------------------------------------------
create table if not exists public.codigos_acesso (
  id             uuid primary key default gen_random_uuid(),
  codigo_hash    text not null unique,              -- SHA-256 do código normalizado
  user_id        uuid not null,                     -- perfil: mesmo user_id dos dados
  device_criador text,                              -- aparelho onde o código nasceu
  ultimo_device  text,                              -- último aparelho que o usou
  modelo         text,
  criado_em      timestamptz not null default now(),
  ultimo_acesso  timestamptz not null default now()
);

create index if not exists idx_codigos_acesso_user
  on public.codigos_acesso (user_id, ultimo_acesso desc);
create index if not exists idx_codigos_acesso_ultimo
  on public.codigos_acesso (ultimo_acesso);

alter table public.codigos_acesso enable row level security;
-- Sem policies: acesso SOMENTE pelas funções SECURITY DEFINER abaixo.
revoke all on table public.codigos_acesso from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3) Funções internas
-- ---------------------------------------------------------------------------
drop function if exists public.codigo_normalizar(text);
create function public.codigo_normalizar(p_codigo text)
returns text
language sql
immutable
as $$
  select upper(regexp_replace(coalesce(p_codigo, ''), '[^a-zA-Z0-9]', '', 'g'));
$$;

-- Gera 10 caracteres de um alfabeto sem letras/números ambíguos (32 símbolos
-- = 50 bits). Formata em dois grupos de 5 para digitar/copiar com facilidade.
drop function if exists public.gerar_codigo_acesso();
create function public.gerar_codigo_acesso()
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea;
  bruto text;
  i integer;
  formatado text;
begin
  loop
    bytes := gen_random_bytes(10);
    bruto := '';
    for i in 0..9 loop
      bruto := bruto || substr(alfabeto, (get_byte(bytes, i) % 32) + 1, 1);
    end loop;
    formatado := substr(bruto, 1, 5) || '-' || substr(bruto, 6, 5);
    exit when not exists (
      select 1 from public.codigos_acesso c
       where c.codigo_hash = encode(digest(replace(formatado, '-', ''), 'sha256'), 'hex')
    );
  end loop;
  return formatado;
end $$;

-- ---------------------------------------------------------------------------
-- 4) Criar um código para o perfil deste aparelho (aparelho já liberado)
-- ---------------------------------------------------------------------------
drop function if exists public.rpc_codigo_criar(text, uuid, text);
create function public.rpc_codigo_criar(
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

  delete from public.codigos_acesso c
   where c.ultimo_acesso < now() - interval '30 days';

  v_codigo := public.gerar_codigo_acesso();
  insert into public.codigos_acesso
    (codigo_hash, user_id, device_criador, ultimo_device, modelo, criado_em, ultimo_acesso)
  values
    (encode(digest(replace(v_codigo, '-', ''), 'sha256'), 'hex'),
     p_user_id, v_device, v_device, nullif(p_modelo, ''), now(), now())
  returning id, criado_em, ultimo_acesso into v_id, v_criado, v_ultimo;

  return query select true, v_codigo, v_criado, v_ultimo, null::text;
end $$;

-- ---------------------------------------------------------------------------
-- 5) Usar um código: valida, renova o último acesso, aplica o perfil e
--    libera ESTE aparelho na portaria (exceto se ele estiver bloqueado).
-- ---------------------------------------------------------------------------
drop function if exists public.rpc_codigo_usar(text, text, text, text, text);
create function public.rpc_codigo_usar(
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

  select c.id, c.user_id, c.criado_em, c.ultimo_acesso
    into v_id, v_user, v_criado, v_ultimo
    from public.codigos_acesso c
   where c.codigo_hash = v_hash;

  if v_id is null then
    -- Limpa vencidos de forma preguiçosa (sem cron): o código consultado já
    -- não existe, então não há o que apagar dele.
    delete from public.codigos_acesso c
     where c.ultimo_acesso < now() - interval '30 days';
    return query select false, 'invalido'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;

  if v_ultimo < now() - interval '30 days' then
    delete from public.codigos_acesso c where c.id = v_id;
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

  update public.codigos_acesso c
     set ultimo_acesso = now(),
         ultimo_device = v_device,
         modelo = coalesce(nullif(p_modelo, ''), c.modelo)
   where c.id = v_id;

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
-- 6) Permissões: só as duas RPCs públicas; nada de SELECT direto na tabela
-- ---------------------------------------------------------------------------
revoke all on function public.codigo_normalizar(text) from public, anon, authenticated;
revoke all on function public.gerar_codigo_acesso() from public, anon, authenticated;
revoke all on function public.rpc_codigo_criar(text, uuid, text) from public, anon, authenticated;
revoke all on function public.rpc_codigo_usar(text, text, text, text, text) from public, anon, authenticated;

grant execute on function public.rpc_codigo_criar(text, uuid, text) to anon, authenticated;
grant execute on function public.rpc_codigo_usar(text, text, text, text, text) to anon, authenticated;
