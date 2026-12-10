-- Week 2: store how each tool's arguments map back to the HTTP request
-- (path/query/header parameters and the JSON body), produced by the OpenAPI converter.
alter table public.tools
  add column binding jsonb not null default '{"params": []}';

-- Parser warnings shown in the console after an upload.
alter table public.api_specs
  add column warnings text[] not null default '{}';

-- Lets the gateway fetch a project's enabled tools quickly.
create index tools_project_enabled_idx on public.tools (project_id) where enabled;
