-- PR-13 (ADR-7): shape check for projects.masking_policy.
--
-- The console validates each rule (path grammar, action, tool) before saving
-- and the gateway re-validates on load, falling back to "no rules" (which masks
-- the most) if a stored policy is malformed. The database guarantees the outer
-- shape and a size bound so one project cannot slow every gateway load.

alter table public.projects
  add constraint projects_masking_policy_shape check (
    jsonb_typeof(masking_policy) = 'object'
    and jsonb_typeof(masking_policy -> 'rules') = 'array'
    and jsonb_array_length(masking_policy -> 'rules') <= 200
    and pg_column_size(masking_policy) <= 65536
  );
