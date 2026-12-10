import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { DATA_REGIONS, type Project } from "@/lib/database.types";
import { gatewayUrl } from "@/lib/env";

const SECTIONS = [
  { title: "Tools", body: "Upload an OpenAPI spec to generate MCP tools, then switch each one on or off.", when: "Week 2" },
  { title: "Consents", body: "End users who connected an agent, what they allowed, and revocations.", when: "Week 3" },
  { title: "Audit log", body: "Every tool call with agent, user, result and masked PII counts.", when: "Week 4" },
];

export default async function ProjectPage({ params }: PageProps<"/dashboard/projects/[id]">) {
  const { id } = await params;
  const { supabase } = await requireUser();
  const { data } = await supabase.from("projects").select("*").eq("id", id).maybeSingle();
  if (!data) notFound();
  const project = data as Project;

  const mcpUrl = `${gatewayUrl.replace(/\/$/, "")}/mcp/${project.slug}`;
  const region = DATA_REGIONS.find((r) => r.value === project.data_region)?.label ?? project.data_region;

  return (
    <>
      <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-900">
        ← Projects
      </Link>
      <h1 className="mt-4 text-2xl font-semibold">{project.name}</h1>

      <dl className="mt-6 grid gap-4 rounded-xl border border-stone-200 bg-white p-6 text-sm sm:grid-cols-3">
        <div className="sm:col-span-3">
          <dt className="text-stone-500">MCP server URL</dt>
          <dd className="mt-1 break-all font-mono">{mcpUrl}</dd>
        </div>
        <div>
          <dt className="text-stone-500">API base URL</dt>
          <dd className="mt-1 break-all">{project.upstream_base_url ?? "Not set"}</dd>
        </div>
        <div>
          <dt className="text-stone-500">Data region</dt>
          <dd className="mt-1">{region}</dd>
        </div>
        <div>
          <dt className="text-stone-500">Created</dt>
          <dd className="mt-1">{new Date(project.created_at).toLocaleDateString("en-CA")}</dd>
        </div>
      </dl>

      <div className="mt-8 grid gap-4 sm:grid-cols-3">
        {SECTIONS.map((s) => (
          <section key={s.title} className="rounded-xl border border-stone-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-medium">{s.title}</h2>
              <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-500">{s.when}</span>
            </div>
            <p className="mt-2 text-sm text-stone-600">{s.body}</p>
          </section>
        ))}
      </div>
    </>
  );
}
