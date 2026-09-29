-- ============================================================================
--  MIGRATION 2026-09-29 · PORTARIA: excluir aparelhos da lista (painel)
--
--  • rpc_gate_excluir(p_token, p_device) → apaga UM aparelho (sai o IP junto)
--  • rpc_gate_limpar(p_token, p_status)  → apaga em lote os de um status
--                                          (ex.: todos os bloqueados)
--
--  Só o dono (token válido) pode chamar. Aparelho excluído que abrir o app de
--  novo entra como NOVO pedido de acesso — é o comportamento esperado de
--  “esquecer este aparelho”.
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

create or replace function public.rpc_gate_excluir(p_token text, p_device text)
returns integer
language plpgsql security definer set search_path = public, extensions
as $$
declare
  apagados integer;
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  delete from public.acessos where device = p_device;
  get diagnostics apagados = row_count;
  return apagados;
end $$;

create or replace function public.rpc_gate_limpar(p_token text, p_status text)
returns integer
language plpgsql security definer set search_path = public, extensions
as $$
declare
  apagados integer;
begin
  if not public.rpc_gate_login(p_token) then
    raise exception 'token inválido';
  end if;
  if p_status is null or p_status not in ('pendente', 'permitido', 'bloqueado') then
    raise exception 'status inválido: %', coalesce(p_status, 'nulo');
  end if;
  delete from public.acessos where status = p_status;
  get diagnostics apagados = row_count;
  return apagados;
end $$;

grant execute on function public.rpc_gate_excluir(text, text) to anon;
grant execute on function public.rpc_gate_limpar(text, text) to anon;
