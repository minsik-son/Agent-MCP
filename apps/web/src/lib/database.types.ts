// Hand-written for week 1. Replace with generated types once a Supabase
// project exists:  supabase gen types typescript --local > src/lib/database.types.ts

export type DataRegion = "ca" | "us" | "kr";

export interface Project {
  id: string;
  org_id: string;
  owner_id: string;
  status: "draft" | "ready" | "suspended" | "deleted";
  name: string;
  slug: string;
  description: string | null;
  upstream_base_url: string | null;
  data_region: DataRegion;
  created_at: string;
  updated_at: string;
}

// B-06: only regions with a real data cell can be chosen. The DB enforces this too.
export const DATA_REGIONS: { value: DataRegion; label: string; available: boolean }[] = [
  { value: "ca", label: "Canada (Montréal)", available: true },
  { value: "us", label: "United States (coming soon)", available: false },
];

export interface ToolRow {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  method: string;
  path: string;
  access: "read" | "write";
  sensitivity: "low" | "medium" | "high";
  enabled: boolean;
  /** Set when a re-uploaded spec changed the tool's endpoint or parameters (B-07). */
  needs_review: boolean;
  input_schema: Record<string, unknown>;
}

export interface ApiSpecRow {
  id: string;
  version: number;
  title: string | null;
  spec_version: string | null;
  warnings: string[];
  created_at: string;
}
