-- ============================================================================
--  MIGRATION 2026-09-29 · NOTIFICAÇÃO PADRÃO (Web Push) — portaria/painel
--
--  Notificação igual às outras do celular (no Android quem entrega é o FCM do
--  Google; no iPhone, com o app na tela inicial, é o serviço da Apple) — chega
--  mesmo com o app fechado. Sem app extra e sem serviço pago: quem envia é a
--  Edge Function `push-acesso` (supabase/functions/push-acesso/index.ts).
--
--  Fluxo:
--   • O dono ativa “Notificações” no painel → o navegador cria uma inscrição
--     (endpoint + chaves) e o app guarda em `push_inscricoes`.
--   • Aparelho NOVO pede acesso → trigger em `acessos` → gate_push() → pg_net →
--     função → notificação nos aparelhos inscritos.
--   • A função atualiza `ultimo_envio/ultimo_ok/falhas` → o painel mostra quem
--     está recebendo (✅/❌) e permite testar aparelho por aparelho.
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

insert into public.gate_config (chave, valor)
values ('vapid_public', 'BEq6m9bQdxaTkE4Rk3CGS9URxjBTIleKY05ZIHnXNqey8YJeV3ZHFKTze4U63CFVqtPGPG3b6QESLQzyDDST6ZQ')
on conflict (chave) do update set valor = excluded.valor;

insert into public.gate_config (chave, valor)
values ('push_segredo', 'b2760b5ef0b26741d349a5c18c85615df03db7ef3c18c377')
on conflict (chave) do update set valor = excluded.valor;

insert into public.gate_config (chave, valor)
values ('push_url', 'https://svuviaayzrkaoykzdnly.supabase.co/functions/v1/push-acesso')
on conflict (chave) do update set valor = excluded.valor;

insert into public.gate_config (chave, valor)
values ('push_ativo', 'sim')
on conflict (chave) do nothing;

-- Inscrições de notificação (uma por aparelho do dono)
create table if not exists public.push_inscricoes (
  device       text primary key,
  endpoint     text not null,
  p256dh       text not null,
  auth         text not null,
  modelo       text,
  plataforma   text,
  criada_em    timestamptz not null default now(),
  ultimo_envio timestamptz,
  ultimo_ok    boolean,
  falhas       integer not null default 0
);

alter table public.push_inscricoes enable row level security;
revoke all on public.push_inscricoes from anon, authenticated;
grant all on public.push_inscricoes to service_role;

-- Envio (banco → função). Interno: só o trigger e o teste do painel chamam.
create or replace function public.gate_push(p_titulo text, p_mensagem text, p_device text default null)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare
  alvo text;
  segredo text;
begin
  if coalesce((select valor from public.gate_config where chave = 'push_ativo'), 'nao') <> 'sim' then
    return;
  end if;
  select valor into alvo from public.gate_config where chave = 'push_url';
  select valor into segredo from public.gate_config where chave = 'push_segredo';
  if alvo is null then
    return;
  end if;
  perform net.http_post(
    url := alvo,
    body := jsonb_strip_nulls(jsonb_build_object('titulo', p_titulo, 'mensagem', p_mensagem, 'device', p_device)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-segredo', coalesce(segredo, '')),
    timeout_milliseconds := 12000
  );
end $$;

revoke execute on function public.gate_push(text, text, text) from public, anon, authenticated;

-- Aparelho NOVO na fila → notificação padrão nos aparelhos do dono
create or replace function public.gate_trigger_novo_acesso()
returns trigger
language plpgsql security definer set search_path = public, extensions
as $$
begin
  perform public.gate_push(
    'Bíblia ARC — pedido de acesso',
    'Aparelho novo pedindo acesso: ' || coalesce(new.modelo, 'não identificado')
      || coalesce(' · IP ' || new.ip_atual, '')
  );
  return new;
end $$;

-- Painel: configuração (chave pública VAPID + estado + quantos inscritos)
create or replace function public.rpc_push_config(p_token text)
returns table (publica text, ativo boolean, inscritos integer)
language sql security definer set search_path = public, extensions
as $$
  select (select valor from public.gate_config where chave = 'vapid_public'),
         coalesce((select valor from public.gate_config where chave = 'push_ativo') = 'sim', false),
         (select count(*)::integer from public.push_inscricoes)
   where public.rpc_gate_login(p_token);
$$;

-- Painel: ativa/atualiza a notificação deste aparelho
create or replace function public.rpc_push_inscrever(
  p_token text, p_device text, p_endpoint text, p_p256dh text, p_auth text,
  p_modelo text default null, p_plataforma text default null
)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  insert into public.push_inscricoes (device, endpoint, p256dh, auth, modelo, plataforma)
  values (p_device, p_endpoint, p_p256dh, p_auth, left(coalesce(p_modelo, ''), 80), left(coalesce(p_plataforma, ''), 40))
  on conflict (device) do update
    set endpoint   = excluded.endpoint,
        p256dh     = excluded.p256dh,
        auth       = excluded.auth,
        modelo     = excluded.modelo,
        plataforma = excluded.plataforma,
        criada_em  = now(),
        falhas     = 0;
end $$;

-- Painel: desliga a notificação (remove a inscrição do aparelho)
create or replace function public.rpc_push_remover(p_token text, p_device text)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  delete from public.push_inscricoes where device = p_device;
end $$;

-- Painel: lista os aparelhos que estão recebendo
create or replace function public.rpc_push_listar(p_token text)
returns table (
  device text, modelo text, plataforma text, criada_em timestamptz,
  ultimo_envio timestamptz, ultimo_ok boolean, falhas integer
)
language sql security definer set search_path = public, extensions
as $$
  select i.device, i.modelo, i.plataforma, i.criada_em, i.ultimo_envio, i.ultimo_ok, i.falhas
    from public.push_inscricoes i
   where public.rpc_gate_login(p_token)
   order by i.criada_em desc;
$$;

-- Painel: envia um teste (todos ou um aparelho específico)
create or replace function public.rpc_push_testar(p_token text, p_device text default null)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  perform public.gate_push(
    'Bíblia ARC — teste',
    'Teste de notificação ✅ Se você recebeu, está funcionando.',
    p_device
  );
end $$;

grant execute on function
  public.rpc_push_config(text),
  public.rpc_push_inscrever(text, text, text, text, text, text, text),
  public.rpc_push_remover(text, text),
  public.rpc_push_listar(text),
  public.rpc_push_testar(text, text)
to anon;
