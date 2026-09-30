-- ============================================================================
--  MIGRATION 2026-09-29 · CHAVE DE IA COMPARTILHADA — VÁRIAS CHAVES (failover)
--
--  • A portaria passa a entregar TODAS as chaves cadastradas (ex.: Google
--    Gemini e Groq) para aparelhos aprovados — o app monta o failover: se uma
--    bate no limite/cota, a outra responde.
--  • A chave NÃO fica no repositório: aqui só a estrutura; os valores são
--    gravados direto no banco (update em public.ia_config).
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

insert into public.ia_config (id, provedor, modelo)
  values ('groq', 'groq', 'openai/gpt-oss-120b')
  on conflict (id) do nothing;

-- ------------------------------------------------------------------ consulta
-- Agora devolve TODAS as chaves ativas (mesma regra: só aparelho aprovado).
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
     where coalesce(c.chave, '') <> ''
     order by c.id; -- ordem estável (gemini, groq, ...)
end $$;

grant execute on function public.rpc_ia_chave(text) to anon;
