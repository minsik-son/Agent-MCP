-- PR-10: consent records (docs/architecture.md ADR-4, B-18).
-- OAuth scopes stay coarse (tools.read / tools.write); which tools, for how long
-- and the history live here. Written only by apps/auth through grant_consent().

alter table public.end_users add column deleted_at timestamptz;

create table public.consents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete restrict,
  end_user_id uuid not null references public.end_users (id) on delete restrict,
  oauth_client_id uuid not null references public.oauth_clients (id) on delete restrict,
  oidc_grant_id text unique,
  scopes text[] not null check (scopes <@ array['tools.read', 'tools.write']),
  status text not null default 'active' check (status in ('active', 'revoked', 'expired', 'superseded')),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by text check (revoked_by in ('user', 'business', 'client', 'system')),
  policy_version text not null,
  locale text not null default 'en' check (locale in ('en', 'fr')),
  created_at timestamptz not null default now()
);
-- One active consent per end user and agent client.
create unique index consents_one_active_idx on public.consents (end_user_id, oauth_client_id)
  where status = 'active';
create index consents_project_created_idx on public.consents (project_id, created_at desc);

create table public.consent_tools (
  consent_id uuid not null references public.consents (id) on delete cascade,
  tool_id uuid not null references public.tools (id) on delete cascade,
  -- The tool's security_hash when the user agreed (B-07: a changed tool needs review).
  security_hash text not null,
  primary key (consent_id, tool_id)
);
create index consent_tools_tool_idx on public.consent_tools (tool_id);

-- Evidence of what happened to each consent. Append-only.
create table public.consent_events (
  id bigint generated always as identity primary key,
  project_id uuid not null,
  consent_id uuid not null,
  end_user_id uuid not null,
  event text not null check (event in ('granted', 'updated', 'revoked', 'expired', 'superseded', 'tool_dropped')),
  actor text not null check (actor in ('user', 'business', 'client', 'system')),
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index consent_events_consent_idx on public.consent_events (consent_id, created_at);
create index consent_events_project_user_idx on public.consent_events (project_id, end_user_id, created_at);

alter table public.consents enable row level security;
alter table public.consent_tools enable row level security;
alter table public.consent_events enable row level security;
create policy "consents: member read" on public.consents
  for select to authenticated using (public.is_project_member(project_id));
create policy "consent_tools: member read" on public.consent_tools
  for select to authenticated using (
    exists (select 1 from public.consents c where c.id = consent_id and public.is_project_member(c.project_id))
  );
create policy "consent_events: member read" on public.consent_events
  for select to authenticated using (public.is_project_member(project_id));
revoke insert, update, delete on public.consents, public.consent_tools, public.consent_events from anon, authenticated;

-- Records an approved consent in one transaction: closes the previous active
-- consent of this user and client (superseded), writes consents,
-- consent_tools and consent_events(granted). Returns the oidc grant ids of the
-- superseded consents so apps/auth can revoke their tokens.
create or replace function public.grant_consent(
  p_project_id uuid,
  p_end_user_id uuid,
  p_client_id text,
  p_oidc_grant_id text,
  p_requested_scopes text[],
  p_tool_ids uuid[],
  p_days integer,
  p_policy_version text,
  p_locale text
)
returns table (consent_id uuid, expires_at timestamptz, scopes text[], superseded_grant_ids text[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
  v_client uuid;
  v_wanted integer;
  v_found integer;
  v_has_write boolean;
  v_scopes text[];
  v_consent uuid;
  v_expires timestamptz;
  v_superseded text[] := '{}';
  r record;
begin
  select p.max_consent_days into v_max
  from public.projects p
  where p.id = p_project_id and p.status in ('draft', 'ready');
  if v_max is null then
    raise exception 'project_unavailable' using errcode = 'P0002';
  end if;
  if p_days is null or p_days < 1 or p_days > v_max then
    raise exception 'consent_days_exceeded' using errcode = '22023';
  end if;

  perform 1 from public.end_users u
  where u.id = p_end_user_id and u.project_id = p_project_id and u.deleted_at is null;
  if not found then
    raise exception 'end_user_unavailable' using errcode = 'P0002';
  end if;

  select c.id into v_client from public.oauth_clients c where c.client_id = p_client_id;
  if v_client is null then
    raise exception 'client_unknown' using errcode = 'P0002';
  end if;

  -- Every chosen tool must be an enabled tool of this project.
  select count(distinct t) into v_wanted from unnest(p_tool_ids) as t;
  select count(*), coalesce(bool_or(t.access = 'write'), false) into v_found, v_has_write
  from public.tools t
  where t.project_id = p_project_id and t.enabled and t.id = any(p_tool_ids);
  if v_wanted = 0 or v_found <> v_wanted then
    raise exception 'tools_unavailable' using errcode = '22023';
  end if;
  if v_has_write and not ('tools.write' = any(p_requested_scopes)) then
    raise exception 'write_scope_missing' using errcode = '22023';
  end if;
  v_scopes := case when v_has_write then array['tools.read', 'tools.write'] else array['tools.read'] end;
  v_expires := now() + make_interval(days => p_days);

  for r in
    update public.consents c set status = 'superseded'
    where c.end_user_id = p_end_user_id and c.oauth_client_id = v_client and c.status = 'active'
    returning c.id, c.oidc_grant_id
  loop
    if r.oidc_grant_id is not null then
      v_superseded := array_append(v_superseded, r.oidc_grant_id);
    end if;
    insert into public.consent_events (project_id, consent_id, end_user_id, event, actor)
    values (p_project_id, r.id, p_end_user_id, 'superseded', 'user');
  end loop;

  insert into public.consents (project_id, end_user_id, oauth_client_id, oidc_grant_id, scopes, expires_at, policy_version, locale)
  values (p_project_id, p_end_user_id, v_client, p_oidc_grant_id, v_scopes, v_expires, p_policy_version, p_locale)
  returning id into v_consent;

  insert into public.consent_tools (consent_id, tool_id, security_hash)
  select v_consent, t.id, coalesce(t.security_hash, '')
  from public.tools t
  where t.project_id = p_project_id and t.id = any(p_tool_ids);

  insert into public.consent_events (project_id, consent_id, end_user_id, event, actor, detail)
  values (p_project_id, v_consent, p_end_user_id, 'granted', 'user',
          jsonb_build_object('tools', v_found, 'days', p_days, 'scopes', to_jsonb(v_scopes)));

  return query select v_consent, v_expires, v_scopes, v_superseded;
end;
$$;
revoke execute on function public.grant_consent(uuid, uuid, text, text, text[], uuid[], integer, text, text) from public, anon, authenticated;
grant execute on function public.grant_consent(uuid, uuid, text, text, text[], uuid[], integer, text, text) to service_role;

-- The consent behind a grant, while it is active (used when issuing access tokens).
create or replace function public.active_consent_for_grant(p_oidc_grant_id text)
returns table (consent_id uuid, project_id uuid, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.project_id, c.expires_at
  from public.consents c
  where c.oidc_grant_id = p_oidc_grant_id and c.status = 'active' and c.expires_at > now();
$$;
revoke execute on function public.active_consent_for_grant(text) from public, anon, authenticated;
grant execute on function public.active_consent_for_grant(text) to service_role;
