-- ============================================================================
--  MIGRATION 2026-09-29 · PORTARIA: usuário + senha do painel
--
--  • O painel passa a pedir USUÁRIO + SENHA (antes: só senha).
--  • Credenciais atuais: usuário `admin` · senha definida abaixo (hash SHA-256).
--  • O hash fica AQUI no banco (lado servidor) — nunca no bundle do app:
--    num site estático, variável de ambiente do Render vira pública (se VITE_)
--    ou fica invisível ao app (sem prefixo). O banco é o cofre correto.
--  • `rpc_gate_login` ganha a assinatura (p_user, p_token) por SOBRECARGA —
--    a versão antiga de 1 parâmetro continua existindo para uso interno das
--    outras RPCs (listar/definir/resumo), que não mudam.
--
--  Trocar a senha/usuário depois:
--    update public.gate_config set valor = encode(digest('NOVA_SENHA','sha256'),'hex')
--     where chave = 'admin_token';
--    update public.gate_config set valor = 'NOVO_USUARIO' where chave = 'admin_user';
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

-- Usuário do painel
insert into public.gate_config (chave, valor)
values ('admin_user', 'admin')
on conflict (chave) do update set valor = excluded.valor;

-- Senha do painel (hash SHA-256 da senha em texto)
insert into public.gate_config (chave, valor)
values ('admin_token', encode(digest('Adminmaster', 'sha256'), 'hex'))
on conflict (chave) do update set valor = excluded.valor;

-- Login do painel: usuário + senha (sobrecarga de rpc_gate_login)
create or replace function public.rpc_gate_login(p_user text, p_token text)
returns boolean
language sql security definer set search_path = public, extensions
as $$
  select coalesce(
    p_user = (select valor from public.gate_config where chave = 'admin_user'),
    false
  )
  and exists (
    select 1 from public.gate_config
     where chave = 'admin_token'
       and valor = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
  );
$$;

grant execute on function public.rpc_gate_login(text, text) to anon;
