-- ============================================================================
--  MIGRATION 2026-09-29 · CHAVE DE IA COMPARTILHADA (Google Gemini)
--
--  • Guarda a chave de IA do dono no banco e a entrega SÓ para aparelhos
--    aprovados na portaria (status 'permitido'). Assim o "✨ Estudar" funciona
--    em qualquer aparelho liberado, sem precisar colar a chave em cada um.
--  • A tabela é fechada (ninguém lê direto): só a função `rpc_ia_chave`
--    (security definer) lê — e devolve vazio para aparelho não aprovado.
--  • A chave NÃO fica no repositório: aqui só a estrutura; o valor é gravado
--    direto no banco (update em public.ia_config).
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

create table if not exists public.ia_config (
  id            text primary key,
  provedor      text not null default 'gemini',
  chave         text not null default '',
  modelo        text,
  atualizado_em timestamptz not null default now()
);

-- ninguém acessa a tabela direto (só a função abaixo)
revoke all on table public.ia_config from anon, authenticated;
alter table public.ia_config enable row level security;

insert into public.ia_config (id, provedor, modelo)
  values ('gemini', 'gemini', 'gemini-flash-latest')
  on conflict (id) do nothing;

-- ---------------------------------------------------------------- consulta
drop function if exists public.rpc_ia_chave(text);

create or replace function public.rpc_ia_chave(p_device text)
returns table (provedor text, chave text, modelo text)
language plpgsql security definer set search_path = public
as $$
begin
  if p_device is null or p_device = '' then
    return;
  end if;
  if not exists (
    select 1 from public.acessos a
     where a.device = p_device and a.status = 'permitido'
  ) then
    return; -- aparelho não aprovado: nada
  end if;
  return query
    select c.provedor, c.chave, c.modelo
      from public.ia_config c
     where c.id = 'gemini' and coalesce(c.chave, '') <> '';
end $$;

grant execute on function public.rpc_ia_chave(text) to anon;
