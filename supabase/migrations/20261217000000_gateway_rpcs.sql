-- PR-11: the gateway's only reads (docs/architecture.md B-08, ADR-5).
-- The gateway holds the service role key; it reads through these two
-- functions so its access is narrow and each request costs one round trip.

-- Project + enabled, reviewed tools. Draft projects are served too until the
-- console can mark a project ready (D-1 step 7); suspended/deleted are not.
create or replace function public.gateway_load_project(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id,
    'slug', p.slug,
    'name', p.name,
    'status', p.status,
    'upstream_base_url', p.upstream_base_url,
    'upstream_auth_mode', p.upstream_auth_mode,
    'masking_policy', p.masking_policy,
    'tools', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'description', t.description, 'method', t.method,
        'path', t.path, 'input_schema', t.input_schema, 'access', t.access,
        'binding', t.binding, 'bound_params', t.bound_params
      ) order by t.name)
      from public.tools t
      where t.project_id = p.id and t.enabled and not t.needs_review
    ), '[]'::jsonb)
  )
  from public.projects p
  where p.slug = p_slug and p.status in ('draft', 'ready');
$$;
revoke execute on function public.gateway_load_project(text) from public, anon, authenticated;
grant execute on function public.gateway_load_project(text) to service_role;

-- A consent the gateway may honour: active, unexpired, end user not deleted.
-- Anything else returns null and the gateway answers 401.
create or replace function public.gateway_load_consent(p_consent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id,
    'project_id', c.project_id,
    'end_user_id', c.end_user_id,
    'external_subject', u.external_subject,
    'scopes', to_jsonb(c.scopes),
    'expires_at', c.expires_at,
    'tool_ids', coalesce((select jsonb_agg(ct.tool_id) from public.consent_tools ct where ct.consent_id = c.id), '[]'::jsonb)
  )
  from public.consents c
  join public.end_users u on u.id = c.end_user_id and u.deleted_at is null
  where c.id = p_consent_id and c.status = 'active' and c.expires_at > now();
$$;
revoke execute on function public.gateway_load_consent(uuid) from public, anon, authenticated;
grant execute on function public.gateway_load_consent(uuid) to service_role;
