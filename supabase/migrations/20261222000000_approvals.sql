-- PR-21 (ADR-8): per-call approval for write tools.
--
-- A write tool call first creates a pending approval bound to the consent,
-- the tool and a hash of the exact arguments. The end user approves it on an
-- Agent Gate page (URL elicitation); the gateway then runs the call once.
--
-- * Approvals last 10 minutes and are used at most once (used_at).
-- * The arguments are kept only so the approval page can show them: sealed
--   with the project-secret envelope (AAD binds project and approval id) and
--   wiped when the user decides. Nothing else stores argument values.
-- * Only the service role reads or writes this table (gateway and apps/auth).

create table public.approvals (
  id uuid primary key,
  project_id uuid not null references public.projects (id) on delete restrict,
  consent_id uuid not null references public.consents (id) on delete restrict,
  end_user_id uuid not null references public.end_users (id) on delete restrict,
  tool_id uuid not null references public.tools (id) on delete cascade,
  args_hash text not null check (args_hash ~ '^[0-9a-f]{64}$'),
  args_key_version integer,
  args_nonce bytea,
  args_ciphertext bytea check (args_ciphertext is null or length(args_ciphertext) <= 70000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz,
  used_at timestamptz
);
create index approvals_lookup_idx on public.approvals (consent_id, tool_id, args_hash, created_at desc);
alter table public.approvals enable row level security;
-- No policies: the console does not read approvals; the audit log records the calls.

-- Gateway: create (or reuse) the pending approval for one exact call.
create or replace function public.approval_request(
  p_id uuid,
  p_project_id uuid,
  p_consent_id uuid,
  p_tool_id uuid,
  p_args_hash text,
  p_key_version integer,
  p_nonce bytea,
  p_ciphertext bytea
)
returns table (id uuid, expires_at timestamptz, reused boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_consent public.consents%rowtype;
  v_existing public.approvals%rowtype;
begin
  select * into v_consent from public.consents c
   where c.id = p_consent_id and c.project_id = p_project_id and c.status = 'active' and c.expires_at > now();
  if not found then
    raise exception 'consent_unavailable';
  end if;
  if not ('tools.write' = any (v_consent.scopes))
     or not exists (
       select 1 from public.consent_tools ct join public.tools t on t.id = ct.tool_id
        where ct.consent_id = p_consent_id and ct.tool_id = p_tool_id and t.access = 'write' and t.enabled and not t.needs_review
     ) then
    raise exception 'tool_not_granted';
  end if;

  select * into v_existing from public.approvals a
   where a.consent_id = p_consent_id and a.tool_id = p_tool_id and a.args_hash = p_args_hash
     and a.status = 'pending' and a.expires_at > now()
   order by a.created_at desc limit 1;
  if found then
    return query select v_existing.id, v_existing.expires_at, true;
    return;
  end if;

  if (select count(*) from public.approvals a where a.consent_id = p_consent_id and a.status = 'pending' and a.expires_at > now()) >= 20 then
    raise exception 'too_many_pending';
  end if;

  insert into public.approvals (id, project_id, consent_id, end_user_id, tool_id, args_hash, args_key_version, args_nonce, args_ciphertext, expires_at)
  values (p_id, p_project_id, p_consent_id, v_consent.end_user_id, p_tool_id, p_args_hash, p_key_version, p_nonce, p_ciphertext, now() + interval '10 minutes');
  return query select p_id, now() + interval '10 minutes', false;
end;
$$;
revoke execute on function public.approval_request(uuid, uuid, uuid, uuid, text, integer, bytea, bytea) from public, anon, authenticated;

-- Gateway: take an approved, unexpired, unused approval for exactly this call. At most once.
create or replace function public.approval_consume(p_consent_id uuid, p_tool_id uuid, p_args_hash text)
returns uuid
language sql
security definer
set search_path = ''
as $$
  update public.approvals a
     set used_at = now()
   where a.id = (
     select x.id from public.approvals x
      where x.consent_id = p_consent_id and x.tool_id = p_tool_id and x.args_hash = p_args_hash
        and x.status = 'approved' and x.used_at is null and x.expires_at > now()
      order by x.decided_at desc
      limit 1
      for update skip locked
   )
     and a.used_at is null
  returning a.id;
$$;
revoke execute on function public.approval_consume(uuid, uuid, text) from public, anon, authenticated;

-- apps/auth: what the approval page shows.
create or replace function public.approval_load(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id,
    'project_id', a.project_id,
    'project_slug', p.slug,
    'project_name', p.name,
    'consent_id', a.consent_id,
    'end_user_id', a.end_user_id,
    'tool_name', t.name,
    'tool_description', t.description,
    'client_name', coalesce(oc.client_name, oc.client_id),
    'status', a.status,
    'expires_at', a.expires_at,
    'used', a.used_at is not null,
    'args_key_version', a.args_key_version,
    'args_nonce', a.args_nonce,
    'args_ciphertext', a.args_ciphertext
  )
  from public.approvals a
  join public.projects p on p.id = a.project_id
  join public.tools t on t.id = a.tool_id
  join public.consents c on c.id = a.consent_id
  join public.oauth_clients oc on oc.id = c.oauth_client_id
  where a.id = p_id;
$$;
revoke execute on function public.approval_load(uuid) from public, anon, authenticated;

-- apps/auth: the end user's decision. Only their own pending, unexpired approval
-- under a still-active consent. The sealed arguments are wiped either way.
create or replace function public.approval_decide(p_id uuid, p_end_user_id uuid, p_approve boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.approvals a
     set status = case when p_approve then 'approved' else 'denied' end,
         decided_at = now(),
         args_key_version = null, args_nonce = null, args_ciphertext = null
   where a.id = p_id
     and a.end_user_id = p_end_user_id
     and a.status = 'pending'
     and a.expires_at > now()
     and exists (select 1 from public.consents c where c.id = a.consent_id and c.status = 'active' and c.expires_at > now());
  return found;
end;
$$;
revoke execute on function public.approval_decide(uuid, uuid, boolean) from public, anon, authenticated;

-- Expired approvals keep no arguments either (run by the same daily job as audit retention).
create or replace function public.approval_wipe_expired()
returns integer
language sql
security definer
set search_path = ''
as $$
  with w as (
    update public.approvals
       set args_key_version = null, args_nonce = null, args_ciphertext = null
     where expires_at <= now() and args_ciphertext is not null
    returning 1
  )
  select count(*)::integer from w;
$$;
revoke execute on function public.approval_wipe_expired() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('approval-wipe-expired', '*/15 * * * *', $job$select public.approval_wipe_expired()$job$);
  end if;
end;
$$;
