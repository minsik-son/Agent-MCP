-- PR-08: data the authorization server (apps/auth) needs (docs/architecture.md ADR-3, E).
-- PR-09 and PR-10 add their tables in later files, in PR order.
--
-- The week-1 oauth_clients, consents and audit_logs tables were never written
-- to: rebuild them. consents comes back in PR-10, audit_logs in PR-14.
drop table public.audit_logs;
drop table public.consents;
drop table public.oauth_clients;

-- Agent clients are global: a CIMD client_id is a URL shared by every project.
-- Written by apps/auth with the service role.
create table public.oauth_clients (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  kind text not null check (kind in ('cimd', 'dcr', 'static')),
  client_name text,
  redirect_hosts text[] not null default '{}',
  verified boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
alter table public.oauth_clients enable row level security;
create policy "oauth_clients: signed-in read" on public.oauth_clients
  for select to authenticated using (true);

-- oidc-provider storage. Ids, uids and user codes are stored as SHA-256
-- hashes, so a database leak does not yield usable codes or refresh tokens.
-- No policies: service role only.
create table public.oidc_payloads (
  kind text not null,
  id text not null,
  payload jsonb not null,
  grant_id text,
  user_code text,
  uid text,
  expires_at timestamptz,
  consumed_at timestamptz,
  primary key (kind, id)
);
create index oidc_payloads_grant_idx on public.oidc_payloads (grant_id) where grant_id is not null;
create index oidc_payloads_uid_idx on public.oidc_payloads (uid) where uid is not null;
create index oidc_payloads_expires_idx on public.oidc_payloads (expires_at);
alter table public.oidc_payloads enable row level security;
revoke all on public.oidc_payloads from anon, authenticated;
