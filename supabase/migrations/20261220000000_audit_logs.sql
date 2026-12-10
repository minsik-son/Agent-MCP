-- PR-14 (ADR-13, B-17): audit log.
--
-- * Monthly range partitions on created_at, plus a DEFAULT partition so a
--   missing month never makes the gateway lose a batch.
-- * Append-only: UPDATE and DELETE fail, except through audit_purge().
-- * No foreign keys: logs outlive soft-deleted projects until retention.
-- * No values: no arguments, response bodies or API error text. `reason` is a
--   fixed code and masked_counts holds only counts by kind.
-- * The gateway writes in batches through audit_insert_batch() (service role only).
--
-- Differences from the design doc's draft: `client_id` (the OAuth client_id
-- text the access token carries) instead of an oauth_clients uuid, and the
-- extra DEFAULT partition.

create sequence public.audit_logs_id_seq;

create table public.audit_logs (
  id bigint not null default nextval('public.audit_logs_id_seq'),
  created_at timestamptz not null default now(),
  project_id uuid not null,
  consent_id uuid,
  end_user_id uuid,
  client_id text check (client_id is null or length(client_id) <= 255),
  tool_id uuid,
  tool_name text not null check (length(tool_name) between 1 and 128),
  access public.tool_access,
  status public.audit_status not null,
  reason text check (reason is null or reason ~ '^[a-z0-9_]{1,40}$'),
  http_status integer check (http_status is null or http_status between 100 and 599),
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  upstream_ms integer check (upstream_ms is null or upstream_ms >= 0),
  response_bytes integer check (response_bytes is null or response_bytes >= 0),
  masked_counts jsonb not null default '{}' check (jsonb_typeof(masked_counts) = 'object'),
  request_id text not null check (length(request_id) between 1 and 64),
  primary key (id, created_at)
) partition by range (created_at);

alter sequence public.audit_logs_id_seq owned by public.audit_logs.id;

create index audit_logs_project_created_idx on public.audit_logs (project_id, created_at desc);
create index audit_logs_project_user_idx on public.audit_logs (project_id, end_user_id, created_at desc);
alter table public.audit_logs enable row level security;
create policy "audit_logs: member read" on public.audit_logs
  for select to authenticated using (public.is_project_member(project_id));

create or replace function public.audit_ensure_partition(p_month date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from date := date_trunc('month', p_month)::date;
  v_to date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_name text := 'audit_logs_' || to_char(v_from, 'YYYY_MM');
begin
  execute format(
    'create table if not exists public.%I partition of public.audit_logs for values from (%L) to (%L)',
    v_name, v_from, v_to
  );
  -- Partitions are reachable directly through the API: deny by default.
  execute format('alter table public.%I enable row level security', v_name);
end;
$$;
revoke execute on function public.audit_ensure_partition(date) from public, anon, authenticated;

create table public.audit_logs_default partition of public.audit_logs default;
alter table public.audit_logs_default enable row level security;

select public.audit_ensure_partition((now() + make_interval(months => n))::date)
from generate_series(0, 3) as n;

-- Next month's partition on the 25th, where pg_cron is available (Supabase: enable it in Database → Extensions).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'audit-ensure-partition',
      '0 0 25 * *',
      $job$select public.audit_ensure_partition((now() + interval '1 month')::date)$job$
    );
  end if;
end;
$$;

-- Append-only tables. Retention and erasure go through audit_purge() only.
create or replace function public.forbid_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('agent_gate.allow_purge', true) = 'on' then
    return old;
  end if;
  raise exception '% is append-only', tg_table_name;
end;
$$;
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function public.forbid_mutation();
create trigger consent_events_append_only before update or delete on public.consent_events
  for each row execute function public.forbid_mutation();
create trigger admin_events_append_only before update or delete on public.admin_events
  for each row execute function public.forbid_mutation();
-- TRUNCATE skips row triggers.
create trigger audit_logs_no_truncate before truncate on public.audit_logs
  for each statement execute function public.forbid_mutation();

create or replace function public.audit_purge(p_project_id uuid, p_before timestamptz, p_end_user_id uuid default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count bigint;
begin
  perform set_config('agent_gate.allow_purge', 'on', true);
  delete from public.audit_logs
  where project_id = p_project_id
    and created_at < p_before
    and (p_end_user_id is null or end_user_id = p_end_user_id);
  get diagnostics v_count = row_count;
  perform set_config('agent_gate.allow_purge', 'off', true);
  return v_count;
end;
$$;
revoke execute on function public.audit_purge(uuid, timestamptz, uuid) from public, anon, authenticated;

-- The gateway's only write (B-08): one batch per call, at most 500 rows.
create or replace function public.audit_insert_batch(p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'audit_insert_batch expects an array';
  end if;
  if jsonb_array_length(p_rows) > 500 then
    raise exception 'audit batch too large';
  end if;
  insert into public.audit_logs (
    created_at, project_id, consent_id, end_user_id, client_id, tool_id, tool_name, access,
    status, reason, http_status, latency_ms, upstream_ms, response_bytes, masked_counts, request_id
  )
  select
    -- Trust the gateway's clock only within a day of ours.
    case when r.created_at between now() - interval '1 day' and now() + interval '5 minutes' then r.created_at else now() end,
    r.project_id, r.consent_id, r.end_user_id, r.client_id, r.tool_id, r.tool_name, r.access,
    r.status, r.reason, r.http_status, r.latency_ms, r.upstream_ms, r.response_bytes,
    coalesce(r.masked_counts, '{}'::jsonb), r.request_id
  from jsonb_to_recordset(p_rows) as r(
    created_at timestamptz, project_id uuid, consent_id uuid, end_user_id uuid, client_id text,
    tool_id uuid, tool_name text, access public.tool_access, status public.audit_status, reason text,
    http_status integer, latency_ms integer, upstream_ms integer, response_bytes integer,
    masked_counts jsonb, request_id text
  );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke execute on function public.audit_insert_batch(jsonb) from public, anon, authenticated;
