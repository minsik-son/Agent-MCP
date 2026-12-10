import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { EMPTY_POLICY, parseMaskingPolicy, type BoundParam, type MaskingPolicy, type OperationBinding } from "@agent-gate/core";
import type { SealedSecret } from "@agent-gate/core/crypto";
import type { AuditRecord, AuditSink } from "./audit.ts";
import type { Config } from "./config.ts";

export interface GatewayToolRow {
  id: string;
  name: string;
  description: string | null;
  method: string;
  path: string;
  inputSchema: Record<string, unknown>;
  access: "read" | "write";
  binding: OperationBinding;
  /** Arguments filled with the user's external_subject (ADR-14). */
  boundParams?: BoundParam[];
}

export type UpstreamAuthMode = "assertion_bearer" | "assertion_header";

export interface GatewayProject {
  id: string;
  slug: string;
  name: string;
  upstreamBaseUrl: string | null;
  /** How the assertion is sent (ADR-2). Defaults to assertion_bearer. */
  upstreamAuthMode?: UpstreamAuthMode;
  /** Field rules for PII masking (ADR-7). Defaults to no rules, which masks the most. */
  maskingPolicy?: MaskingPolicy;
  /** Enabled tools that passed review, sorted by name. */
  tools: GatewayToolRow[];
}

/** A consent the gateway may honour (active, unexpired, end user not deleted). */
export interface GatewayConsent {
  id: string;
  projectId: string;
  endUserId: string;
  /** The business's own id for this user (for the assertion in PR-12). */
  externalSubject: string;
  scopes: string[];
  expiresAt: number;
  toolIds: string[];
}

/**
 * The gateway's only reads (B-08): one RPC each, cached by the caller.
 */
export interface GatewayStore extends AuditSink {
  loadProject(slug: string): Promise<GatewayProject | null>;
  loadConsent(consentId: string): Promise<GatewayConsent | null>;
  /** Encrypted static headers for assertion_header mode. */
  loadUpstreamHeaders(projectId: string): Promise<SealedHeader[]>;
}

export interface SealedHeader extends SealedSecret {
  /** Lower-case header name; also the secret's name (part of its AAD). */
  name: string;
}

// PostgREST sends bytea as "\\x…" hex text.
const fromBytea = (v: unknown) => Buffer.from(String(v).replace(/^\\x/, ""), "hex");

interface ProjectJson {
  id: string;
  slug: string;
  name: string;
  upstream_base_url: string | null;
  upstream_auth_mode: UpstreamAuthMode;
  masking_policy: unknown;
  tools: {
    id: string;
    name: string;
    description: string | null;
    method: string;
    path: string;
    input_schema: Record<string, unknown>;
    access: "read" | "write";
    binding: OperationBinding;
    bound_params: BoundParam[] | null;
  }[];
}

interface ConsentJson {
  id: string;
  project_id: string;
  end_user_id: string;
  external_subject: string;
  scopes: string[];
  expires_at: string;
  tool_ids: string[];
}

/** A broken policy must not stop the gateway or loosen masking: fall back to no rules. */
function readPolicy(slug: string, raw: unknown): MaskingPolicy {
  try {
    return parseMaskingPolicy(raw);
  } catch (e) {
    console.error("[gateway] invalid masking policy, using the default", { project: slug, error: (e as Error).message });
    return EMPTY_POLICY;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads with the service role key, which bypasses RLS, but only through the
 * two SECURITY DEFINER functions, which scope every row themselves.
 */
export class SupabaseStore implements GatewayStore {
  private readonly db: SupabaseClient;

  constructor(db: SupabaseClient) {
    this.db = db;
  }

  async loadProject(slug: string): Promise<GatewayProject | null> {
    const { data, error } = await this.db.rpc("gateway_load_project", { p_slug: slug });
    if (error) throw error;
    const p = data as ProjectJson | null;
    if (!p) return null;
    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      upstreamBaseUrl: p.upstream_base_url,
      upstreamAuthMode: p.upstream_auth_mode,
      maskingPolicy: readPolicy(p.slug, p.masking_policy),
      tools: p.tools.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        method: t.method,
        path: t.path,
        inputSchema: t.input_schema,
        access: t.access,
        binding: t.binding,
        boundParams: t.bound_params ?? [],
      })),
    };
  }

  async loadUpstreamHeaders(projectId: string): Promise<SealedHeader[]> {
    const { data, error } = await this.db.rpc("gateway_load_upstream_headers", { p_project_id: projectId });
    if (error) throw error;
    return ((data ?? []) as { name: string; key_version: number; nonce: string; ciphertext: string }[]).map((r) => ({
      name: r.name,
      keyVersion: r.key_version,
      nonce: fromBytea(r.nonce),
      ciphertext: fromBytea(r.ciphertext),
    }));
  }

  /** ADR-13: one RPC per batch. */
  async insertAudit(rows: AuditRecord[]): Promise<void> {
    const { error } = await this.db.rpc("audit_insert_batch", {
      p_rows: rows.map((r) => ({
        created_at: r.createdAt,
        project_id: r.projectId,
        consent_id: r.consentId,
        end_user_id: r.endUserId,
        client_id: r.clientId,
        tool_id: r.toolId,
        tool_name: r.toolName,
        access: r.access,
        status: r.status,
        reason: r.reason,
        http_status: r.httpStatus,
        latency_ms: r.latencyMs,
        upstream_ms: r.upstreamMs,
        response_bytes: r.responseBytes,
        masked_counts: r.maskedCounts,
        request_id: r.requestId,
      })),
    });
    if (error) throw error;
  }

  async loadConsent(consentId: string): Promise<GatewayConsent | null> {
    if (!UUID.test(consentId)) return null;
    const { data, error } = await this.db.rpc("gateway_load_consent", { p_consent_id: consentId });
    if (error) throw error;
    const c = data as ConsentJson | null;
    if (!c) return null;
    return {
      id: c.id,
      projectId: c.project_id,
      endUserId: c.end_user_id,
      externalSubject: c.external_subject,
      scopes: c.scopes,
      expiresAt: Date.parse(c.expires_at),
      toolIds: c.tool_ids,
    };
  }
}

/** Local development and tests without Supabase. Counts reads so tests can check the cache. */
export class InMemoryStore implements GatewayStore {
  readonly projects: GatewayProject[];
  readonly consents = new Map<string, GatewayConsent & { status: "active" | "revoked" }>();
  readonly reads = { project: 0, consent: 0, headers: 0 };
  readonly headers = new Map<string, SealedHeader[]>();
  readonly audit: AuditRecord[] = [];

  constructor(projects: Omit<GatewayProject, "tools">[], tools: Record<string, GatewayToolRow[]> = {}) {
    this.projects = projects.map((p) => ({ ...p, tools: [...(tools[p.id] ?? [])].sort((a, b) => a.name.localeCompare(b.name)) }));
  }

  async loadProject(slug: string) {
    this.reads.project++;
    return this.projects.find((p) => p.slug === slug) ?? null;
  }

  async loadConsent(consentId: string) {
    this.reads.consent++;
    const c = this.consents.get(consentId);
    if (!c || c.status !== "active" || c.expiresAt <= Date.now()) return null;
    const { status: _status, ...consent } = c;
    return consent;
  }

  async loadUpstreamHeaders(projectId: string) {
    this.reads.headers++;
    return this.headers.get(projectId) ?? [];
  }

  async insertAudit(rows: AuditRecord[]) {
    this.audit.push(...rows);
  }
}

export function createStore(config: Config): GatewayStore {
  if (config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY) {
    return new SupabaseStore(
      createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
    );
  }
  console.warn("[gateway] Supabase is not configured; serving the in-memory demo project only.");
  return new InMemoryStore([{ id: "demo", slug: "demo", name: "Demo Shop", upstreamBaseUrl: null }]);
}
