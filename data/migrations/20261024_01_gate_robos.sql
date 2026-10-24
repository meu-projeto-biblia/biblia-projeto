-- ============================================================================
--  MIGRATION 2026-10-24 · PORTARIA: ignora robôs/crawlers
--
--  Por quê: Googlebot, Google-Read-Aloud, Lighthouse e prévias de link também
--  executam o JS do app. Sem cache/identidade, cada visita ganha um UUID novo e
--  entrava na fila como “aparelho novo” — e o dono recebia um push aleatório
--  (foi o caso do Google-Read-Aloud em 66.249.88.104, “Linux · San Jose”).
--
--  Agora:
--   • rpc_gate_verificar() reconhece o robô pelo User-Agent/IP e devolve
--     'bloqueado' SEM inserir em `acessos` — não cria pedido nem notificação.
--   • O trigger também não notifica linhas de robô (defesa em profundidade
--     para chamadas antigas/inserts fora da RPC).
--   • Limpa pedidos PENDENTES de robôs que já estavam na fila.
--   • Pessoas de verdade continuam iguais: entram na fila e notificam normal.
--
--  A lista de robôs é a mesma de `src/utils/robos.js`. Se mudar uma, mude a
--  outra.
--
--  Idempotente. Aplicar:
--    npm run db:migrar -- --arquivo=20261024_01_gate_robos.sql
-- ============================================================================

create or replace function public.gate_eh_robo(p_user_agent text, p_ip text)
returns boolean
language sql
immutable
set search_path = pg_catalog, public
as $$
  select coalesce(p_user_agent, '') ~* E'(bot\\b|crawler|spider|slurp|headless|lighthouse|pagespeed|read-aloud|googlebot|google-read-aloud|google-inspectiontool|googleother|adsbot-google|mediapartners-google|apis-google|feedfetcher-google|bingbot|bingpreview|skypeuripreview|yandex|baiduspider|duckduckbot|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|chatgpt-user|claudebot|anthropic-ai|ccbot|perplexitybot|oai-searchbot|amazonbot|applebot|facebookexternalhit|facebot|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|whatsapp|vkshare|curl/|wget/|python-requests|python-urllib|go-http-client|java/|okhttp|axios/|ia_archiver|uptimerobot|pingdom|statuscake|gtmetrix)'
      or coalesce(p_ip, '') like '66.249.%';
$$;

revoke execute on function public.gate_eh_robo(text, text) from public, anon, authenticated;

-- ------------------------------------------------------------------- trigger
-- Não avisa para robô. (A RPC nova nem insere; isto cobre versões antigas e
-- qualquer outro caminho que venha a inserir na tabela.)
create or replace function public.gate_trigger_novo_acesso()
returns trigger
language plpgsql security definer set search_path = public, extensions
as $$
begin
  if public.gate_eh_robo(new.user_agent, new.ip_atual) then
    return new;
  end if;
  perform public.gate_push(
    'Bíblia ARC — pedido de acesso',
    'Aparelho novo pedindo acesso: ' || coalesce(new.modelo, 'não identificado')
      || coalesce(' · IP ' || new.ip_atual, '')
  );
  return new;
end $$;

-- ------------------------------------------------------------------ verificar
-- Remove a versão antiga de 3 argumentos (anterior ao p_local). Ela não tinha o
-- filtro e ainda podia ser chamada por um bundle antigo guardado em cache.
drop function if exists public.rpc_gate_verificar(text, text, text);

-- Mesma função da migration 20260929_11, com o corte dos robôs antes do insert.
create or replace function public.rpc_gate_verificar(
  p_device text default null,
  p_modelo text default null,
  p_user_agent text default null,
  p_local text default null
)
returns table (
  status text,
  device text,
  ip text,
  modelo text,
  local text,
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

  -- Crawler: bloqueia e NÃO cria registro. Sem insert não há trigger/push.
  if public.gate_eh_robo(p_user_agent, v_ip) then
    return query
      select 'bloqueado'::text, v_device, v_ip, null::text, null::text,
             now(), now(), 0::bigint, null::timestamptz;
    return;
  end if;

  -- UM registro por APARELHO — a chave é o UUID, não o IP.
  insert into public.acessos (device, ip_atual, ip_primeiro, modelo, local, user_agent)
  values (v_device, v_ip, v_ip, nullif(p_modelo, ''), nullif(p_local, ''), nullif(p_user_agent, ''))
  on conflict (device) do update
    set ip_atual       = v_ip,
        -- o dado mais novo vence: é ele que traz o modelo real do aparelho
        modelo         = coalesce(excluded.modelo, public.acessos.modelo),
        local          = coalesce(excluded.local, public.acessos.local),
        user_agent     = coalesce(excluded.user_agent, public.acessos.user_agent),
        tentativas     = public.acessos.tentativas + 1,
        atualizado_em  = now(),
        acessos        = public.acessos.acessos
                         + case when public.acessos.status = 'permitido' then 1 else 0 end,
        ultimo_acesso  = case when public.acessos.status = 'permitido'
                              then now() else public.acessos.ultimo_acesso end;

  return query
    select a.status, a.device, a.ip_atual, a.modelo, a.local, a.criado_em, a.atualizado_em,
           a.acessos, a.ultimo_acesso
      from public.acessos a
     where a.device = v_device;
end $$;

grant execute on function public.rpc_gate_verificar(text, text, text, text) to anon;

-- ------------------------------------------------------------------- limpeza
-- Remove só pedidos ainda PENDENTES de robôs (não toca em aparelhos aprovados).
delete from public.acessos
 where status = 'pendente'
   and public.gate_eh_robo(user_agent, ip_atual);
