import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { OperationBinding } from "@agent-gate/core";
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
}

export interface GatewayProject {
  id: string;
  slug: string;
  name: string;
  upstreamBaseUrl: string | null;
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
export interface GatewayStore {
  loadProject(slug: string): Promise<GatewayProject | null>;
  loadConsent(consentId: string): Promise<GatewayConsent | null>;
}

interface ProjectJson {
  id: string;
  slug: string;
  name: string;
  upstream_base_url: string | null;
  tools: {
    id: string;
    name: string;
    description: string | null;
    method: string;
    path: string;
    input_schema: Record<string, unknown>;
    access: "read" | "write";
    binding: OperationBinding;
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
      tools: p.tools.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        method: t.method,
        path: t.path,
        inputSchema: t.input_schema,
        access: t.access,
        binding: t.binding,
      })),
    };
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
  readonly reads = { project: 0, consent: 0 };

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
