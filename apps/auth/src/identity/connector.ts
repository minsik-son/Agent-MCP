/**
 * How a project's end users prove who they are (ADR-1). The authorization
 * server never holds their passwords: it hands the login step to the business
 * and gets back a stable user id (`external_subject`).
 *
 * MVP connectors: `signed_handoff` (PR-09). `oidc` federation follows in PR-19.
 */
export type ConnectorKind = "signed_handoff" | "oidc";

export class IdentityError extends Error {
  /** A short code for logs and tests; never shown with secrets. */
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Longest `sub` we accept (ADR-1 check 6). */
export const MAX_SUBJECT_LENGTH = 255;
