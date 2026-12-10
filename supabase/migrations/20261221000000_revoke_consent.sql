-- PR-15 (D-4): revoking consents.
--
-- Three entry points end in the same transaction: the end user on
-- /connections, the business in the console, and the agent client through
-- /token/revocation. Each marks the consent revoked, records who did it in
-- consent_events, and returns the oidc-provider grant id so apps/auth can
-- delete the grant and every token issued under it.
--
-- Written only by apps/auth (service role). The console reaches it through
-- apps/auth's internal API, never directly.

create or replace function public.revoke_consent(
  p_project_id uuid,
  p_consent_id uuid,
  p_actor text,
  p_end_user_id uuid default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grant_id text;
  v_end_user_id uuid;
begin
  if p_actor not in ('user', 'business', 'client', 'system') then
    raise exception 'invalid_actor';
  end if;
  update public.consents c
     set status = 'revoked', revoked_at = now(), revoked_by = p_actor
   where c.id = p_consent_id
     and c.project_id = p_project_id
     and c.status = 'active'
     -- An end user can only revoke their own consents.
     and (p_end_user_id is null or c.end_user_id = p_end_user_id)
  returning c.oidc_grant_id, c.end_user_id into v_grant_id, v_end_user_id;
  if not found then
    return null;
  end if;
  insert into public.consent_events (project_id, consent_id, end_user_id, event, actor)
  values (p_project_id, p_consent_id, v_end_user_id, 'revoked', p_actor);
  -- Callers need a non-null value to know the revoke happened.
  return coalesce(v_grant_id, '');
end;
$$;
revoke execute on function public.revoke_consent(uuid, uuid, text, uuid) from public, anon, authenticated;

-- /token/revocation knows only the grant.
create or replace function public.revoke_consent_by_grant(p_oidc_grant_id text, p_actor text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_consent public.consents%rowtype;
begin
  select * into v_consent from public.consents
   where oidc_grant_id = p_oidc_grant_id and status = 'active';
  if not found then
    return null;
  end if;
  perform public.revoke_consent(v_consent.project_id, v_consent.id, p_actor);
  return v_consent.id;
end;
$$;
revoke execute on function public.revoke_consent_by_grant(text, text) from public, anon, authenticated;
