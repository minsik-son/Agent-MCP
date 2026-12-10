-- Agent Gate: initial schema (MVP week 1)
--
-- Business side (console):  projects -> api_specs -> tools
-- End-user side (consent):   end_users -> consents (per OAuth client)
-- Runtime:                   audit_logs (written by the gateway with the service role)
--
-- RLS: a signed-in business user sees only rows of projects they own.
-- End-user consent rows and audit logs are written by the gateway / OAuth server
-- with the service role, which bypasses RLS.

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.data_region as enum ('ca', 'us', 'kr');
create type public.tool_access as enum ('read', 'write');
create type public.sensitivity as enum ('low', 'medium', 'high');
create type public.audit_status as enum ('ok', 'denied', 'error');

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Business accounts
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  company_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- Create a profile row whenever someone signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, new.raw_user_meta_data ->> 'display_name');
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Projects: one per business API exposed through the gateway
-- ---------------------------------------------------------------------------
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  -- Used in the public MCP URL: https://<gateway>/mcp/<slug>
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$'),
  description text,
  upstream_base_url text check (upstream_base_url is null or upstream_base_url ~ '^https?://'),
  data_region public.data_region not null default 'ca',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index projects_owner_id_idx on public.projects (owner_id);

create trigger projects_updated_at before update on public.projects
  for each row execute function public.set_updated_at();

-- True when the signed-in user owns the project. SECURITY DEFINER so child
-- table policies don't recurse through projects' own RLS.
create or replace function public.is_project_owner(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.projects
    where id = p_project_id and owner_id = (select auth.uid())
  );
$$;

-- ---------------------------------------------------------------------------
-- OpenAPI specs uploaded for a project (week 2 parses them into tools)
-- ---------------------------------------------------------------------------
create table public.api_specs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  version integer not null default 1,
  source_format text not null check (source_format in ('json', 'yaml')),
  source text not null,
  title text,
  spec_version text,
  created_at timestamptz not null default now(),
  unique (project_id, version)
);

-- ---------------------------------------------------------------------------
-- Tools: one per OpenAPI operation, toggled on/off by the business
-- ---------------------------------------------------------------------------
create table public.tools (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  spec_id uuid references public.api_specs (id) on delete set null,
  name text not null check (name ~ '^[a-zA-Z0-9_-]{1,64}$'),
  description text,
  method text not null check (method in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  path text not null,
  input_schema jsonb not null default '{"type":"object"}',
  access public.tool_access not null default 'read',
  sensitivity public.sensitivity not null default 'medium',
  enabled boolean not null default false,
  rate_limit_per_min integer check (rate_limit_per_min is null or rate_limit_per_min > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, name)
);

create trigger tools_updated_at before update on public.tools
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- OAuth clients (agents such as Claude, ChatGPT) registered per project
-- ---------------------------------------------------------------------------
create table public.oauth_clients (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  client_id text not null unique,
  client_name text,
  redirect_uris text[] not null default '{}',
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- End users of the business who connect an agent to their account
-- ---------------------------------------------------------------------------
create table public.end_users (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  -- The user's id in the business's own system (never their email or name).
  external_subject text not null,
  created_at timestamptz not null default now(),
  unique (project_id, external_subject)
);

-- ---------------------------------------------------------------------------
-- Consents: which agent may use which tools for which end user, until when
-- ---------------------------------------------------------------------------
create table public.consents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  end_user_id uuid not null references public.end_users (id) on delete cascade,
  oauth_client_id uuid not null references public.oauth_clients (id) on delete cascade,
  -- Tool names the user agreed to.
  scopes text[] not null default '{}',
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index consents_project_id_idx on public.consents (project_id);
create index consents_end_user_id_idx on public.consents (end_user_id);
create index consents_active_idx on public.consents (end_user_id, oauth_client_id)
  where revoked_at is null;

-- ---------------------------------------------------------------------------
-- Audit log: one row per tool call through the gateway (append-only)
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects (id) on delete cascade,
  consent_id uuid references public.consents (id) on delete set null,
  end_user_id uuid references public.end_users (id) on delete set null,
  oauth_client_id uuid references public.oauth_clients (id) on delete set null,
  tool_name text not null,
  status public.audit_status not null,
  http_status integer,
  latency_ms integer,
  -- Counts by PII kind, e.g. {"email": 1, "phone": 2}. Never the values themselves.
  masked_counts jsonb not null default '{}',
  error_message text,
  request_id text,
  created_at timestamptz not null default now()
);

create index audit_logs_project_created_idx on public.audit_logs (project_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.api_specs enable row level security;
alter table public.tools enable row level security;
alter table public.oauth_clients enable row level security;
alter table public.end_users enable row level security;
alter table public.consents enable row level security;
alter table public.audit_logs enable row level security;

-- profiles: each user reads and edits their own
create policy "profiles: read own" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profiles: update own" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- projects: owners have full control
create policy "projects: read own" on public.projects
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "projects: insert own" on public.projects
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "projects: update own" on public.projects
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "projects: delete own" on public.projects
  for delete to authenticated using (owner_id = (select auth.uid()));

-- api_specs, tools, oauth_clients: owners manage them from the console
create policy "api_specs: owner all" on public.api_specs
  for all to authenticated
  using (public.is_project_owner(project_id)) with check (public.is_project_owner(project_id));
create policy "tools: owner all" on public.tools
  for all to authenticated
  using (public.is_project_owner(project_id)) with check (public.is_project_owner(project_id));
create policy "oauth_clients: owner read" on public.oauth_clients
  for select to authenticated using (public.is_project_owner(project_id));

-- end_users, consents, audit_logs: owners can read; only the service role writes
create policy "end_users: owner read" on public.end_users
  for select to authenticated using (public.is_project_owner(project_id));
create policy "consents: owner read" on public.consents
  for select to authenticated using (public.is_project_owner(project_id));
create policy "audit_logs: owner read" on public.audit_logs
  for select to authenticated using (public.is_project_owner(project_id));
