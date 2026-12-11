import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import type { Project } from "@/lib/database.types";

export const metadata: Metadata = { title: "Projects" };

export default async function DashboardPage() {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("projects")
    .select("id, name, slug, data_region, created_at")
    .neq("status", "deleted")
    .order("created_at", { ascending: false });
  const projects = (data ?? []) as Pick<Project, "id" | "name" | "slug" | "data_region" | "created_at">[];

  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Projects</h1>
        <Link
          href="/dashboard/projects/new"
          className="rounded-md bg-fg px-3 py-2 text-sm font-medium text-bg hover:bg-fg/85"
        >
          New project
        </Link>
      </div>

      {error && <p className="mt-6 text-sm text-danger">Could not load projects: {error.message}</p>}

      {projects.length === 0 ? (
        <div className="mt-10 rounded-xl border border-dashed border-line-strong p-10 text-center">
          <p className="font-medium">No projects yet</p>
          <p className="mt-1 text-sm text-muted">
            A project is one API you open to AI agents. Create one to get its MCP URL.
          </p>
        </div>
      ) : (
        <ul className="mt-8 divide-y divide-line rounded-xl border border-line bg-surface">
          {projects.map((p) => (
            <li key={p.id}>
              <Link href={`/dashboard/projects/${p.id}`} className="flex items-center justify-between px-5 py-4 hover:bg-hover">
                <div>
                  <p className="font-medium">{p.name}</p>
                  <p className="text-sm text-subtle">{p.slug}</p>
                </div>
                <span className="text-xs uppercase text-subtle">{p.data_region}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
