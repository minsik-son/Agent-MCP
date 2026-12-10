import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { OperationBinding } from "@agent-gate/core";
import type { Config } from "./config.ts";

export interface GatewayProject {
  id: string;
  slug: string;
  name: string;
  upstreamBaseUrl: string | null;
}

export interface GatewayToolRow {
  name: string;
  description: string | null;
  method: string;
  path: string;
  inputSchema: Record<string, unknown>;
  access: "read" | "write";
  binding: OperationBinding;
}

export interface GatewayStore {
  findProject(slug: string): Promise<GatewayProject | null>;
  /** Only tools the business switched on. */
  listEnabledTools(projectId: string): Promise<GatewayToolRow[]>;
}

/**
 * Reads with the service role key, which bypasses RLS. Every query must be
 * scoped to the project explicitly.
 */
export class SupabaseStore implements GatewayStore {
  private readonly db: SupabaseClient;

  constructor(db: SupabaseClient) {
    this.db = db;
  }

  async findProject(slug: string): Promise<GatewayProject | null> {
    const { data, error } = await this.db
      .from("projects")
      .select("id, slug, name, upstream_base_url")
      .eq("slug", slug)
      // Suspended and deleted projects stop serving immediately.
      .in("status", ["draft", "ready"])
      .maybeSingle();
    if (error) throw error;
    return data
      ? { id: data.id, slug: data.slug, name: data.name, upstreamBaseUrl: data.upstream_base_url }
      : null;
  }

  async listEnabledTools(projectId: string): Promise<GatewayToolRow[]> {
    const { data, error } = await this.db
      .from("tools")
      .select("name, description, method, path, input_schema, access, binding")
      .eq("project_id", projectId)
      .eq("enabled", true)
      .order("name");
    if (error) throw error;
    return (data ?? []).map((t) => ({
      name: t.name,
      description: t.description,
      method: t.method,
      path: t.path,
      inputSchema: t.input_schema,
      access: t.access,
      binding: t.binding,
    }));
  }
}

/** Local development and tests without Supabase. */
export class InMemoryStore implements GatewayStore {
  private readonly projects: GatewayProject[];
  private readonly tools: Record<string, GatewayToolRow[]>;

  constructor(projects: GatewayProject[], tools: Record<string, GatewayToolRow[]> = {}) {
    this.projects = projects;
    this.tools = tools;
  }

  async findProject(slug: string) {
    return this.projects.find((p) => p.slug === slug) ?? null;
  }

  async listEnabledTools(projectId: string) {
    return this.tools[projectId] ?? [];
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
