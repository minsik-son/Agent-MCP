-- PR-19: OIDC federation connector (docs/architecture.md ADR-1).
-- The columns already exist (PR-09); an oidc connector must name its issuer and
-- client. The client secret lives in project_secrets (kind 'oidc_client_secret').
alter table public.project_identity_connectors
  add constraint project_identity_connectors_oidc check (
    kind <> 'oidc' or (oidc_issuer is not null and oidc_client_id is not null)
  );
