-- ============================================================================
--  MIGRATION 2026-09-29 · PORTARIA: notificações de pedido de acesso (ntfy)
--
--  Como funciona (gratuito, sem servidor novo e sem segundo serviço):
--   • O banco (Supabase) envia o aviso sozinho: pg_net → ntfy.sh (canal secreto).
--   • O dono instala o app ntfy (Android/iOS) ou abre ntfy.sh e assina o canal.
--   • Todo aparelho NOVO que pedir acesso dispara a notificação (trigger).
--   • O painel mostra o canal, envia um teste e lista os aparelhos do dono.
--
--  Canal: sorteado na primeira aplicação (gate_config 'ntfy_topico').
--    Trocar:   update public.gate_config set valor = 'meu-canal-secreto'
--               where chave = 'ntfy_topico';   (depois assine o novo no app)
--    Desligar: update public.gate_config set valor = 'nao' where chave = 'ntfy_ativo';
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

create extension if not exists pg_net;

-- Canal secreto (sorteado) + liga/desliga
insert into public.gate_config (chave, valor)
values ('ntfy_topico', 'arc-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20))
on conflict (chave) do nothing;

insert into public.gate_config (chave, valor)
values ('ntfy_ativo', 'sim')
on conflict (chave) do nothing;

-- Aparelhos do dono (onde o painel foi aberto) — para saber quem recebe
create table if not exists public.painel_dispositivos (
  device       text primary key,
  modelo       text,
  plataforma   text,
  notif_ok     boolean not null default false,
  primeira_vez timestamptz not null default now(),
  visto_em     timestamptz not null default now()
);

alter table public.painel_dispositivos enable row level security;
revoke all on public.painel_dispositivos from anon, authenticated;
grant all on public.painel_dispositivos to service_role;

-- Envio (usado pelo trigger e pelo teste do painel) — interno, não é API.
create or replace function public.gate_avisar(p_titulo text, p_mensagem text)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare
  topico text;
begin
  if coalesce((select valor from public.gate_config where chave = 'ntfy_ativo'), 'nao') <> 'sim' then
    return;
  end if;
  select valor into topico from public.gate_config where chave = 'ntfy_topico';
  if topico is null or topico = '' then
    return;
  end if;
  perform net.http_post(
    url := 'https://ntfy.sh/' || topico,
    body := jsonb_build_object(
      'title', p_titulo,
      'message', p_mensagem,
      'priority', 4,
      'tags', jsonb_build_array('bell', 'lock')
    ),
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 8000
  );
end $$;

revoke execute on function public.gate_avisar(text, text) from public, anon, authenticated;

-- Aviso automático: todo aparelho NOVO que entrar na fila notifica o dono.
create or replace function public.gate_trigger_novo_acesso()
returns trigger
language plpgsql security definer set search_path = public, extensions
as $$
begin
  perform public.gate_avisar(
    'Bíblia ARC — pedido de acesso',
    'Aparelho novo pedindo acesso: ' || coalesce(new.modelo, 'não identificado')
      || coalesce(' · IP ' || new.ip_atual, '')
  );
  return new;
end $$;

drop trigger if exists trg_gate_novo_acesso on public.acessos;
create trigger trg_gate_novo_acesso
after insert on public.acessos
for each row when (new.status = 'pendente')
execute function public.gate_trigger_novo_acesso();

-- Painel: canal + estado (para exibir e copiar)
create or replace function public.rpc_gate_notificacoes(p_token text)
returns table (topico text, ativo boolean)
language sql security definer set search_path = public, extensions
as $$
  select (select valor from public.gate_config where chave = 'ntfy_topico'),
         coalesce((select valor from public.gate_config where chave = 'ntfy_ativo') = 'sim', false)
   where public.rpc_gate_login(p_token);
$$;

-- Painel: envia um teste de notificação
create or replace function public.rpc_gate_testar(p_token text)
returns boolean
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  perform public.gate_avisar(
    'Bíblia ARC — teste',
    'Teste de notificação ✅ Se você recebeu, o aviso de novos acessos está funcionando.'
  );
  return true;
end $$;

-- Painel: registra/atualiza este aparelho como "aparelho do dono"
create or replace function public.rpc_gate_registrar_dono(
  p_token text, p_device text, p_modelo text, p_plataforma text
)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  insert into public.painel_dispositivos (device, modelo, plataforma)
  values (p_device, left(coalesce(p_modelo, ''), 80), left(coalesce(p_plataforma, ''), 40))
  on conflict (device) do update
    set modelo = excluded.modelo,
        plataforma = excluded.plataforma,
        visto_em = now();
end $$;

-- Painel: lista os aparelhos do dono (quem pode receber as notificações)
create or replace function public.rpc_gate_donos(p_token text)
returns table (
  device text, modelo text, plataforma text, notif_ok boolean,
  primeira_vez timestamptz, visto_em timestamptz
)
language sql security definer set search_path = public, extensions
as $$
  select d.device, d.modelo, d.plataforma, d.notif_ok, d.primeira_vez, d.visto_em
    from public.painel_dispositivos d
   where public.rpc_gate_login(p_token)
   order by d.visto_em desc;
$$;

-- Painel: marca se um aparelho do dono está recebendo a notificação
create or replace function public.rpc_gate_marcar_dono(p_token text, p_device text, p_notif_ok boolean)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  update public.painel_dispositivos
     set notif_ok = p_notif_ok
   where device = p_device;
end $$;

grant execute on function
  public.rpc_gate_notificacoes(text),
  public.rpc_gate_testar(text),
  public.rpc_gate_registrar_dono(text, text, text, text),
  public.rpc_gate_donos(text),
  public.rpc_gate_marcar_dono(text, text, boolean)
to anon;

