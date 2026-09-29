-- ============================================================================
--  MIGRATION 2026-09-29 · CONTROLE DE ACESSO (soft gate) — portaria do app
--
--  Objetivo: liberar o app apenas para DISPOSITIVOS aprovados (fila de
--  solicitações com IP · modelo do celular · horário) + painel do administrador.
--
--  Como funciona (100% sem servidor extra — o gate roda no app):
--    • cada aparelho gera um `device` (UUID no LocalStorage) e chama
--      `rpc_gate_verificar` ao abrir o app;
--    • a função lê o IP REAL dos cabeçalhos do PostgREST e cria/atualiza a
--      solicitação quando o aparelho é novo;
--    • o painel (rota #/painel do app, protegido por senha) lista, aprova e
--      bloqueia aparelhos via `rpc_gate_*` (senha conferida por hash SHA-256).
--
--  Idempotente. Aplicar:  npm run db:migrar
--  Trocar a senha do painel:
--    update public.gate_config set valor = encode(digest('NOVA_SENHA','sha256'),'hex')
--     where chave = 'admin_token';
--
--  Observação honesta: é um gate SOCIAL (o app é estático e os dados têm URL
--  pública) — inibe acesso casual/indexação, mas não é uma barreira de
--  segurança contra alguém técnico. Para bloqueio real seria preciso um
--  servidor/proxy na frente (ou plano Scale no Render).
-- ============================================================================

-- ---------------------------------------------------------------- tabelas ---
create table if not exists public.acessos (
  device        text primary key,                    -- UUID do aparelho
  ip_atual      text,
  ip_primeiro   text,
  modelo        text,                                -- ex.: "Pixel 7", "iPhone"
  user_agent    text,
  status        text not null default 'pendente'
                check (status in ('pendente', 'permitido', 'bloqueado')),
  tentativas    integer not null default 1,          -- quantas vezes abriu o app
  acessos       bigint  not null default 0,          -- heartbeats já liberados
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  ultimo_acesso timestamptz
);

create index if not exists idx_acessos_status
  on public.acessos (status, atualizado_em desc);

create table if not exists public.gate_config (
  chave text primary key,
  valor text not null
);

alter table public.acessos enable row level security;
alter table public.gate_config enable row level security;
-- Sem policies: o acesso é SOMENTE pelas funções SECURITY DEFINER abaixo.

-- Senha inicial do painel (hash SHA-256 — troque pelo comando no cabeçalho).
insert into public.gate_config (chave, valor)
values ('admin_token', 'bf81abe58631b216e1fdfd6decd8c596519b736d7a131ce2d5cb87a03df13868')
on conflict (chave) do nothing;

-- ------------------------------------------------------------------ RPCs ---
-- Login do painel: confere a senha contra o hash guardado.
create or replace function public.rpc_gate_login(p_token text)
returns boolean
language sql security definer set search_path = public, extensions
as $$
  select exists (
    select 1 from public.gate_config
     where chave = 'admin_token'
       and valor = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
  );
$$;

-- Verificação feita pelo app ao abrir: cria a solicitação se for aparelho
-- novo, vincula o IP atual e devolve o status (pendente/permitido/bloqueado).
create or replace function public.rpc_gate_verificar(
  p_device text default null,
  p_modelo text default null,
  p_user_agent text default null
)
returns table (
  status text,
  device text,
  ip text,
  modelo text,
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

  insert into public.acessos (device, ip_atual, ip_primeiro, modelo, user_agent)
  values (v_device, v_ip, v_ip, nullif(p_modelo, ''), nullif(p_user_agent, ''))
  on conflict (device) do update
    set ip_atual       = v_ip,
        modelo         = coalesce(public.acessos.modelo, excluded.modelo),
        user_agent     = coalesce(public.acessos.user_agent, excluded.user_agent),
        tentativas     = public.acessos.tentativas + 1,
        atualizado_em  = now(),
        acessos        = public.acessos.acessos
                         + case when public.acessos.status = 'permitido' then 1 else 0 end,
        ultimo_acesso  = case when public.acessos.status = 'permitido'
                              then now() else public.acessos.ultimo_acesso end;

  return query
    select a.status, a.device, a.ip_atual, a.modelo, a.criado_em, a.atualizado_em,
           a.acessos, a.ultimo_acesso
      from public.acessos a
     where a.device = v_device;
end $$;

-- Lista completa para o painel (só com a senha certa).
create or replace function public.rpc_gate_listar(p_token text)
returns table (
  device text,
  ip_atual text,
  ip_primeiro text,
  modelo text,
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
    select a.device, a.ip_atual, a.ip_primeiro, a.modelo, a.status, a.tentativas,
           a.acessos, a.criado_em, a.atualizado_em, a.ultimo_acesso
      from public.acessos a
     order by (a.status = 'pendente') desc, a.atualizado_em desc;
end $$;

-- Muda o status de um aparelho (só com a senha certa).
create or replace function public.rpc_gate_definir(p_token text, p_device text, p_status text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido' using errcode = '28000';
  end if;
  if p_status not in ('pendente', 'permitido', 'bloqueado') then
    raise exception 'status inválido' using errcode = '22023';
  end if;
  update public.acessos
     set status = p_status, atualizado_em = now()
   where device = p_device;
end $$;

-- Resumo para o "sino" do painel (novos/pendentes/permitidos/bloqueados).
create or replace function public.rpc_gate_resumo(p_token text, p_desde timestamptz default null)
returns table (pendentes bigint, novos bigint, permitidos bigint, bloqueados bigint)
language plpgsql security definer set search_path = public
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido' using errcode = '28000';
  end if;
  return query
    select (select count(*) from public.acessos where status = 'pendente'),
           (select count(*) from public.acessos
             where p_desde is not null and atualizado_em > p_desde),
           (select count(*) from public.acessos where status = 'permitido'),
           (select count(*) from public.acessos where status = 'bloqueado');
end $$;

-- --------------------------------------------------------------- permissões ---
-- Tabelas fechadas; apenas as RPCs ficam disponíveis para o app (anon).
revoke all on public.acessos from anon, authenticated;
revoke all on public.gate_config from anon, authenticated;
grant execute on function public.rpc_gate_login(text) to anon;
grant execute on function public.rpc_gate_verificar(text, text, text) to anon;
grant execute on function public.rpc_gate_listar(text) to anon;
grant execute on function public.rpc_gate_definir(text, text, text) to anon;
grant execute on function public.rpc_gate_resumo(text, timestamptz) to anon;
