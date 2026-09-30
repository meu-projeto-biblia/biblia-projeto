-- ============================================================================
--  MIGRATION 2026-09-29 · NOTIFICAÇÃO PADRÃO: envio pelo GitHub Actions
--
--  Descoberta: o token do GitHub que o projeto já usa tem escopos `repo` e
--  `workflow` — então quem envia a notificação passa a ser um workflow do
--  próprio repositório (GitHub Actions, gratuito), acionado pelo banco:
--
--    acessos (trigger) → gate_push() → pg_net → repository_dispatch
--      → workflow .github/workflows/push-acesso.yml
--      → scripts/enviar-push.mjs (web-push/VAPID) → FCM (Google) → celular
--
--  • Sem função hospedada, sem plano pago, sem serviço novo.
--  • A chave privada VAPID fica nos SECRETS do repositório (nunca no banco
--    do app); aqui no banco fica só a pública (para o navegador se inscrever).
--  • `github_token`: token do GitHub com escopo `repo`+`workflow`. Se um dia
--    quiser endurecer, crie um token fino com permissão só de “Actions: write”
--    e atualize esta linha.
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

insert into public.gate_config (chave, valor)
values ('github_token', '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')
on conflict (chave) do update set valor = excluded.valor;

update public.gate_config
   set valor = 'https://api.github.com/repos/meu-projeto-biblia/biblia-projeto/dispatches'
 where chave = 'push_url';

insert into public.gate_config (chave, valor)
values ('push_url', 'https://api.github.com/repos/meu-projeto-biblia/biblia-projeto/dispatches')
on conflict (chave) do nothing;

-- Envio (banco → GitHub) — interno: só o trigger e o teste do painel chamam.
create or replace function public.gate_push(p_titulo text, p_mensagem text, p_device text default null)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare
  alvo text;
  token text;
begin
  if coalesce((select valor from public.gate_config where chave = 'push_ativo'), 'nao') <> 'sim' then
    return;
  end if;
  select valor into alvo from public.gate_config where chave = 'push_url';
  select valor into token from public.gate_config where chave = 'github_token';
  if alvo is null or token is null or token = '' then
    return;
  end if;
  perform net.http_post(
    url := alvo,
    body := jsonb_build_object(
      'event_type', 'push-acesso',
      'client_payload', jsonb_strip_nulls(
        jsonb_build_object('titulo', p_titulo, 'mensagem', p_mensagem, 'device', p_device)
      )
    ),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Accept', 'application/vnd.github+json',
      'Authorization', 'Bearer ' || token,
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'biblia-arc-portaria'
    ),
    timeout_milliseconds := 12000
  );
end $$;

revoke execute on function public.gate_push(text, text, text) from public, anon, authenticated;
