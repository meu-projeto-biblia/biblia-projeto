-- ============================================================================
--  MIGRATION 2026-09-29 · TEXTUS: `texto_grego` pode ficar vazio
--
--  A base pública que usamos (byztxt/greektext-scrivener, domínio público)
--  traz o texto TRANSLITERADO em letras latinas (h=η, w=ω, f=φ…) — ou seja,
--  sem o grego politônico. Em vez de inventar letras gregas (risco de erro
--  textual), a coluna `texto_grego` fica vazia nesses versículos e o app mostra
--  a transliteração, a tradução literal, o Strong e a diferença normalmente.
--
--  Idempotente. Aplicar:  npm run db:migrar
-- ============================================================================

alter table public.textus_receptus alter column texto_grego drop not null;
