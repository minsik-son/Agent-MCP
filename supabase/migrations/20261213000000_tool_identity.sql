-- PR-06: atomic spec apply and tool identity (docs/architecture.md B-07, B-16).
--
-- * A tool is identified by its operation_key (the OpenAPI operationId, or
--   "METHOD /path" when the spec has none), not by its display name.
-- * security_hash covers what decides what a call does (method, path,
--   access, binding). When it changes, the tool is switched off and flagged
--   for review, so a re-uploaded spec can never silently expose a different
--   operation under an enabled tool (B-07).
-- * text_hash covers what the agent reads (name, description, input schema).
--   A change keeps the tool's setting but is recorded in tool_revisions.
-- * apply_spec() does the whole upload in one transaction (B-16).

alter table public.tools
  add column operation_key text,
  add column security_hash text,
  add column text_hash text,
  add column needs_review boolean not null default false,
  add column tags text[] not null default '{}',
  add column bound_params jsonb not null default '[]',
  add column response_schema jsonb;

-- Hashes are computed in the database, never taken from the caller: the RPC
-- below can be called directly through the API with any payload.
-- jsonb's text form is canonical (sorted keys, no duplicate keys).
create or replace function public.tool_security_hash(p_method text, p_path text, p_access public.tool_access, p_binding jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(
    jsonb_build_object('method', p_method, 'path', p_path, 'access', p_access, 'binding', p_binding)::text,
    'UTF8')), 'hex');
$$;

create or replace function public.tool_text_hash(p_name text, p_description text, p_input_schema jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(
    jsonb_build_object('name', p_name, 'description', p_description, 'input_schema', p_input_schema)::text,
    'UTF8')), 'hex');
$$;

update public.tools set
  operation_key = method || ' ' || path,
  security_hash = public.tool_security_hash(method, path, access, binding),
  text_hash = public.tool_text_hash(name, description, input_schema)
where operation_key is null;

alter table public.tools
  alter column operation_key set not null,
  alter column security_hash set not null,
  alter column text_hash set not null,
  add constraint tools_operation_key_length check (char_length(operation_key) between 1 and 300),
  add constraint tools_project_operation_key unique (project_id, operation_key);

-- Two tools may swap names within one upload; check name uniqueness at commit.
alter table public.tools drop constraint tools_project_id_name_key;
alter table public.tools
  add constraint tools_project_id_name_key unique (project_id, name) deferrable initially deferred;

create table public.tool_revisions (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects (id) on delete cascade,
  tool_id uuid not null references public.tools (id) on delete cascade,
  spec_id uuid references public.api_specs (id) on delete set null,
  security_hash text not null,
  text_hash text not null,
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);
create index tool_revisions_tool_idx on public.tool_revisions (tool_id, created_at desc);
alter table public.tool_revisions enable row level security;
create policy "tool_revisions: member read" on public.tool_revisions
  for select to authenticated using (public.is_project_member(project_id));
-- No write policies: rows are written only by apply_spec().

-- ---------------------------------------------------------------------------
-- apply_spec: store a new spec version and sync the project's tools atomically.
--
-- p_spec:  { source_format, source, title, spec_version, warnings[], server_url }
-- p_tools: [{ operation_key, name, description, method, path, input_schema,
--             access, binding }]
-- Returns: { spec_id, version, total, added, removed, needs_review, text_changed }
-- ---------------------------------------------------------------------------
create or replace function public.apply_spec(p_project_id uuid, p_spec jsonb, p_tools jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project public.projects%rowtype;
  v_spec_id uuid;
  v_version integer;
  v_tool jsonb;
  v_existing public.tools%rowtype;
  v_tool_id uuid;
  v_security text;
  v_text text;
  v_keep uuid[] := '{}';
  v_added integer := 0;
  v_removed integer := 0;
  v_review integer := 0;
  v_text_changed integer := 0;
begin
  -- security definer bypasses RLS, so check membership here.
  if not public.is_project_member(p_project_id) then
    raise exception 'project not found' using errcode = '42501';
  end if;

  -- Locking the project row serialises uploads, so version numbers never race.
  select * into v_project from public.projects where id = p_project_id for update;
  if not found or v_project.status = 'deleted' then
    raise exception 'project not found' using errcode = '42501';
  end if;

  if jsonb_typeof(p_tools) is distinct from 'array' or jsonb_array_length(p_tools) = 0 then
    raise exception 'no tools in spec' using errcode = '22023';
  end if;
  if jsonb_array_length(p_tools) > 200 then
    raise exception 'too many tools' using errcode = '22023';
  end if;

  select coalesce(max(version), 0) + 1 into v_version from public.api_specs where project_id = p_project_id;

  insert into public.api_specs (project_id, version, source_format, source, title, spec_version, warnings)
  values (
    p_project_id,
    v_version,
    p_spec->>'source_format',
    p_spec->>'source',
    p_spec->>'title',
    p_spec->>'spec_version',
    coalesce(array(select jsonb_array_elements_text(coalesce(p_spec->'warnings', '[]'))), '{}')
  )
  returning id into v_spec_id;

  for v_tool in select * from jsonb_array_elements(p_tools) loop
    v_security := public.tool_security_hash(
      v_tool->>'method', v_tool->>'path', (v_tool->>'access')::public.tool_access, coalesce(v_tool->'binding', '{"params": []}'));
    v_text := public.tool_text_hash(
      v_tool->>'name', v_tool->>'description', coalesce(v_tool->'input_schema', '{"type":"object"}'));

    -- Match by identity first. Rows created before PR-06 were keyed
    -- "METHOD /path", so fall back to the name for those.
    select * into v_existing from public.tools
    where project_id = p_project_id and operation_key = v_tool->>'operation_key';
    if not found then
      select * into v_existing from public.tools
      where project_id = p_project_id and name = v_tool->>'name'
        and operation_key = method || ' ' || path
        and not (id = any (v_keep));
    end if;

    if v_existing.id is null then
      insert into public.tools (
        project_id, spec_id, operation_key, name, description, method, path,
        input_schema, access, binding, enabled, security_hash, text_hash)
      values (
        p_project_id, v_spec_id, v_tool->>'operation_key', v_tool->>'name', v_tool->>'description',
        v_tool->>'method', v_tool->>'path', coalesce(v_tool->'input_schema', '{"type":"object"}'),
        (v_tool->>'access')::public.tool_access, coalesce(v_tool->'binding', '{"params": []}'),
        false, v_security, v_text)
      returning id into v_tool_id;
      v_added := v_added + 1;
    else
      v_tool_id := v_existing.id;
      if v_existing.security_hash is distinct from v_security then
        v_review := v_review + 1;
      elsif v_existing.text_hash is distinct from v_text then
        v_text_changed := v_text_changed + 1;
      end if;

      update public.tools set
        spec_id = v_spec_id,
        operation_key = v_tool->>'operation_key',
        name = v_tool->>'name',
        description = v_tool->>'description',
        method = v_tool->>'method',
        path = v_tool->>'path',
        input_schema = coalesce(v_tool->'input_schema', '{"type":"object"}'),
        access = (v_tool->>'access')::public.tool_access,
        binding = coalesce(v_tool->'binding', '{"params": []}'),
        security_hash = v_security,
        text_hash = v_text,
        -- B-07: a changed operation is switched off until the business reviews it.
        enabled = case when v_existing.security_hash is distinct from v_security then false else enabled end,
        needs_review = needs_review or (v_existing.security_hash is distinct from v_security)
      where id = v_tool_id;
    end if;

    if v_existing.id is null
       or v_existing.security_hash is distinct from v_security
       or v_existing.text_hash is distinct from v_text then
      insert into public.tool_revisions (project_id, tool_id, spec_id, security_hash, text_hash, snapshot)
      values (p_project_id, v_tool_id, v_spec_id, v_security, v_text, v_tool);
    end if;

    v_keep := v_keep || v_tool_id;
    v_existing := null;
  end loop;

  delete from public.tools where project_id = p_project_id and not (id = any (v_keep));
  get diagnostics v_removed = row_count;

  if v_project.upstream_base_url is null and coalesce(p_spec->>'server_url', '') ~ '^https?://' then
    update public.projects set upstream_base_url = p_spec->>'server_url' where id = p_project_id;
  end if;

  insert into public.admin_events (org_id, project_id, actor_user_id, action, target, detail)
  values (
    v_project.org_id, p_project_id, (select auth.uid()), 'spec.applied', v_spec_id::text,
    jsonb_build_object('version', v_version, 'total', jsonb_array_length(p_tools), 'added', v_added,
      'removed', v_removed, 'needs_review', v_review, 'text_changed', v_text_changed));

  return jsonb_build_object(
    'spec_id', v_spec_id, 'version', v_version, 'total', jsonb_array_length(p_tools), 'added', v_added,
    'removed', v_removed, 'needs_review', v_review, 'text_changed', v_text_changed);
end;
$$;

revoke execute on function public.apply_spec(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.apply_spec(uuid, jsonb, jsonb) to authenticated;
revoke execute on function public.tool_security_hash(text, text, public.tool_access, jsonb) from public, anon;
revoke execute on function public.tool_text_hash(text, text, jsonb) from public, anon;
grant execute on function public.tool_security_hash(text, text, public.tool_access, jsonb) to authenticated, service_role;
grant execute on function public.tool_text_hash(text, text, jsonb) to authenticated, service_role;
