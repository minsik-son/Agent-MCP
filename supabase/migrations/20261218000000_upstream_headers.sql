-- PR-12: static headers the business's API needs besides the user assertion
-- (docs/architecture.md ADR-2, upstream_auth_mode = 'assertion_header'), e.g.
-- X-Api-Key. Stored encrypted in project_secrets (kind 'upstream_header',
-- name = lower-case header name) by apps/auth; opened only by the gateway.
create or replace function public.gateway_load_upstream_headers(p_project_id uuid)
returns table (name text, key_version smallint, nonce bytea, ciphertext bytea)
language sql
stable
security definer
set search_path = ''
as $$
  select s.name, s.key_version, s.nonce, s.ciphertext
  from public.project_secrets s
  where s.project_id = p_project_id and s.kind = 'upstream_header'
  order by s.name;
$$;
revoke execute on function public.gateway_load_upstream_headers(uuid) from public, anon, authenticated;
grant execute on function public.gateway_load_upstream_headers(uuid) to service_role;

-- Header names must be safe to send (the gateway checks again).
alter table public.project_secrets
  add constraint project_secrets_upstream_header_name check (
    kind <> 'upstream_header' or name ~ '^[a-z0-9][a-z0-9-]{0,63}$'
  );
