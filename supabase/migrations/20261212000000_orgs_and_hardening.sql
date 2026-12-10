-- PR-04: organizations, region lock, slug immutability, DB hardening (B-06, B-19, B-22).
-- Source: docs/architecture.md E절 마이그레이션 초안.

create type public.org_role as enum ('owner', 'admin', 'member');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  plan text not null default 'free' check (plan in ('free', 'starter', 'growth', 'enterprise')),
  created_at timestamptz not null default now()
);

create table public.organization_members (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null default 'member',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index organization_members_user_idx on public.organization_members (user_id);

alter table public.projects
  add column org_id uuid references public.organizations (id) on delete restrict,
  add column status text not null default 'draft' check (status in ('draft', 'ready', 'suspended', 'deleted')),
  add column deleted_at timestamptz,
  add column upstream_auth_mode text not null default 'assertion_bearer'
    check (upstream_auth_mode in ('assertion_bearer', 'assertion_header')),
  add column max_consent_days integer not null default 365 check (max_consent_days between 1 and 365),
  add column masking_policy jsonb not null default '{"rules": []}',
  add column upstream_verified_at timestamptz;

-- Backfill: one personal organization per existing user.
do $$
declare
  r record;
  v_org uuid;
begin
  for r in select id from auth.users loop
    insert into public.organizations (name) values ('Personal') returning id into v_org;
    insert into public.organization_members (org_id, user_id, role) values (v_org, r.id, 'owner');
    update public.projects set org_id = v_org where owner_id = r.id;
  end loop;
end $$;

alter table public.projects alter column org_id set not null;
create index projects_org_id_idx on public.projects (org_id);

-- B-06: only the region that really exists can be stored.
alter table public.projects add constraint projects_region_available check (data_region = 'ca');

-- New sign-ups get a profile and a personal organization.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  insert into public.profiles (id, display_name)
  values (new.id, new.raw_user_meta_data ->> 'display_name');
  insert into public.organizations (name) values ('Personal') returning id into v_org;
  insert into public.organization_members (org_id, user_id, role) values (v_org, new.id, 'owner');
  return new;
end;
$$;

create or replace function public.is_org_member(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = (select auth.uid())
  );
$$;

create or replace function public.is_project_member(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.projects p
    join public.organization_members m on m.org_id = p.org_id
    where p.id = p_project_id and m.user_id = (select auth.uid())
  );
$$;

-- Existing child-table policies call is_project_owner(); keep the name, change the rule.
create or replace function public.is_project_owner(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_project_member(p_project_id);
$$;

-- B-22
revoke execute on function public.is_org_member(uuid) from public, anon;
revoke execute on function public.is_project_member(uuid) from public, anon;
revoke execute on function public.is_project_owner(uuid) from public, anon;
grant execute on function public.is_org_member(uuid) to authenticated, service_role;
grant execute on function public.is_project_member(uuid) to authenticated, service_role;
grant execute on function public.is_project_owner(uuid) to authenticated, service_role;

drop policy "projects: read own" on public.projects;
drop policy "projects: insert own" on public.projects;
drop policy "projects: update own" on public.projects;
drop policy "projects: delete own" on public.projects;
create policy "projects: member read" on public.projects
  for select to authenticated using (public.is_org_member(org_id));
create policy "projects: member insert" on public.projects
  for insert to authenticated with check (public.is_org_member(org_id));
create policy "projects: member update" on public.projects
  for update to authenticated using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
-- No delete policy: projects are soft-deleted (status = 'deleted') by a server action.

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
create policy "organizations: member read" on public.organizations
  for select to authenticated using (public.is_org_member(id));
create policy "organization_members: member read" on public.organization_members
  for select to authenticated using (public.is_org_member(org_id));

-- ADR-11: slugs never change and are never reused.
create table public.retired_slugs (
  slug text primary key,
  retired_at timestamptz not null default now()
);
alter table public.retired_slugs enable row level security;

create or replace function public.projects_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.slug <> old.slug then
      raise exception 'project slug is immutable';
    end if;
    if new.status = 'deleted' and old.status <> 'deleted' then
      insert into public.retired_slugs (slug) values (old.slug) on conflict do nothing;
      new.deleted_at = now();
    end if;
    return new;
  end if;
  if exists (select 1 from public.retired_slugs where slug = new.slug) then
    raise exception 'project slug is retired';
  end if;
  return new;
end;
$$;
create trigger projects_guard before insert or update on public.projects
  for each row execute function public.projects_guard();

-- Console changes that matter for audits (SOC 2 evidence).
create table public.admin_events (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  project_id uuid,
  actor_user_id uuid,
  action text not null check (action ~ '^[a-z0-9_.]{1,60}$'),
  target text,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index admin_events_org_created_idx on public.admin_events (org_id, created_at desc);
alter table public.admin_events enable row level security;
create policy "admin_events: member read" on public.admin_events
  for select to authenticated using (public.is_org_member(org_id));

-- owner_id stays as "created by" for history; ownership is now org_id.
comment on column public.projects.owner_id is 'User who created the project. Access is decided by org_id membership.';
