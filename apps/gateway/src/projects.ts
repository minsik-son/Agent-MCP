import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Config } from "./config.ts";

export interface GatewayProject {
  id: string;
  slug: string;
  name: string;
}

export interface ProjectStore {
  findBySlug(slug: string): Promise<GatewayProject | null>;
}

/** Reads projects with the service role key (bypasses RLS; gateway is trusted). */
export class SupabaseProjectStore implements ProjectStore {
  constructor(private readonly db: SupabaseClient) {}

  async findBySlug(slug: string): Promise<GatewayProject | null> {
    const { data, error } = await this.db
      .from("projects")
      .select("id, slug, name")
      .eq("slug", slug)
      .maybeSingle();
    if (error) throw error;
    return data;
  }
}

/** Local development without Supabase: only the "demo" project exists. */
export class InMemoryProjectStore implements ProjectStore {
  constructor(private readonly projects: GatewayProject[]) {}

  async findBySlug(slug: string) {
    return this.projects.find((p) => p.slug === slug) ?? null;
  }
}

export function createProjectStore(config: Config): ProjectStore {
  if (config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY) {
    return new SupabaseProjectStore(
      createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
    );
  }
  console.warn("[gateway] Supabase is not configured; serving the in-memory demo project only.");
  return new InMemoryProjectStore([{ id: "demo", slug: "demo", name: "Demo Shop" }]);
}
