-- PR-09: how each project signs its end users in, and encrypted project secrets
-- (docs/architecture.md ADR-1, ADR-2). Both are written only by apps/auth.

create table public.project_identity_connectors (
  project_id uuid primary key references public.projects (id) on delete cascade,
  kind text not null check (kind in ('signed_handoff', 'oidc')),
  connect_url text check (connect_url ~ '^https?://'),
  handoff_alg text check (handoff_alg in ('HS256', 'ES256')),
  handoff_jwks_url text check (handoff_jwks_url ~ '^https://'),
  oidc_issuer text check (oidc_issuer ~ '^https://'),
  oidc_client_id text,
  updated_at timestamptz not null default now(),
  constraint project_identity_connectors_handoff check (
    kind <> 'signed_handoff'
    or (connect_url is not null and handoff_alg is not null
        and (handoff_alg <> 'ES256' or handoff_jwks_url is not null))
  )
);
alter table public.project_identity_connectors enable row level security;
create policy "project_identity_connectors: member read" on public.project_identity_connectors
  for select to authenticated using (public.is_project_member(project_id));

-- Encrypted with AES-256-GCM by apps/auth (envelope.ts). No policies: service role only.
create table public.project_secrets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  kind text not null check (kind in ('handoff_hs256', 'oidc_client_secret', 'upstream_header')),
  name text not null default '',
  key_version smallint not null,
  nonce bytea not null,
  ciphertext bytea not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (project_id, kind, name)
);
alter table public.project_secrets enable row level security;
revoke all on public.project_secrets from anon, authenticated;

-- The console shows whether a secret exists and when it was made, never the value.
create or replace function public.project_secret_status(p_project_id uuid)
returns table (kind text, name text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select s.kind, s.name, s.created_at
  from public.project_secrets s
  where s.project_id = p_project_id and public.is_project_member(p_project_id);
$$;
revoke execute on function public.project_secret_status(uuid) from public, anon;
grant execute on function public.project_secret_status(uuid) to authenticated;
