// Hand-written for week 1. Replace with generated types once a Supabase
// project exists:  supabase gen types typescript --local > src/lib/database.types.ts

export type DataRegion = "ca" | "us" | "kr";

export interface Project {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string | null;
  upstream_base_url: string | null;
  data_region: DataRegion;
  created_at: string;
  updated_at: string;
}

export const DATA_REGIONS: { value: DataRegion; label: string }[] = [
  { value: "ca", label: "Canada" },
  { value: "us", label: "United States" },
  { value: "kr", label: "South Korea" },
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
}

export interface ApiSpecRow {
  id: string;
  version: number;
  title: string | null;
  spec_version: string | null;
  warnings: string[];
  created_at: string;
}
