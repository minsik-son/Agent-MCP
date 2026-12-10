import { EMPTY_POLICY, parseMaskingPolicy, type MaskingPolicy } from "@agent-gate/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { DATA_REGIONS, type ApiSpecRow, type Project, type ToolRow } from "@/lib/database.types";
import { authUrl, gatewayUrl } from "@/lib/env";
import { BaseUrlForm } from "./base-url-form";
import { MaskingSettings } from "./masking-settings";
import { SignInSettings, type SignInSettingsProps } from "./sign-in-settings";
import { SpecUpload } from "./spec-upload";
import { UpstreamAuthSettings } from "./upstream-auth-settings";
import { ToolList } from "./tool-list";

const LATER = [
  { title: "Consents", body: "End users who connected an agent, what they allowed, and revocations.", when: "Week 3" },
];

export default async function ProjectPage({ params }: PageProps<"/dashboard/projects/[id]">) {
  const { id } = await params;
  const { supabase } = await requireUser();
  const [{ data }, { data: toolData }, { data: specData }, { data: connectorData }, { data: secretData }] = await Promise.all([
    supabase.from("projects").select("*").eq("id", id).neq("status", "deleted").maybeSingle(),
    supabase
      .from("tools")
      .select("id, project_id, name, description, method, path, access, sensitivity, enabled, needs_review, input_schema, binding, bound_params")
      .eq("project_id", id)
      .order("path")
      .order("method"),
    supabase
      .from("api_specs")
      .select("id, version, title, spec_version, warnings, created_at")
      .eq("project_id", id)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("project_identity_connectors")
      .select("kind, connect_url, handoff_alg, handoff_jwks_url, oidc_issuer, oidc_client_id")
      .eq("project_id", id)
      .maybeSingle(),
    supabase.rpc("project_secret_status", { p_project_id: id }),
  ]);
  if (!data) notFound();
  const project = data as Project;
  const tools = (toolData ?? []) as ToolRow[];
  const spec = specData as ApiSpecRow | null;
  const connector = connectorData as SignInSettingsProps["connector"];
  const secrets = (secretData ?? []) as { kind: string; created_at: string }[];
  const secretCreatedAt = secrets.find((s) => s.kind === "handoff_hs256")?.created_at ?? null;
  const oidcSecretCreatedAt = secrets.find((s) => s.kind === "oidc_client_secret")?.created_at ?? null;
  const staticHeader = (secrets as { kind: string; name: string; created_at: string }[]).find((s) => s.kind === "upstream_header") ?? null;

  let maskingPolicy: MaskingPolicy;
  try {
    maskingPolicy = parseMaskingPolicy(project.masking_policy);
  } catch {
    maskingPolicy = EMPTY_POLICY;
  }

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
        <div className="sm:col-span-3">
          <dt className="text-stone-500">API base URL</dt>
          <dd className="mt-1">
            <BaseUrlForm projectId={project.id} value={project.upstream_base_url} />
          </dd>
        </div>
        <div>
          <dt className="text-stone-500">Data region</dt>
          <dd className="mt-1">{region}</dd>
        </div>
        <div>
          <dt className="text-stone-500">API spec</dt>
          <dd className="mt-1">{spec ? `${spec.title ?? "Untitled"} · v${spec.version}` : "Not uploaded"}</dd>
        </div>
        <div>
          <dt className="text-stone-500">Created</dt>
          <dd className="mt-1">{new Date(project.created_at).toLocaleDateString("en-CA")}</dd>
        </div>
      </dl>

      <section className="mt-8 rounded-xl border border-stone-200 bg-white p-6">
        <h2 className="text-lg font-medium">Tools</h2>
        <div className="mt-4 grid gap-8 lg:grid-cols-[1fr_2fr]">
          <SpecUpload projectId={project.id} hasSpec={Boolean(spec)} />
          {tools.length > 0 ? (
            <ToolList projectId={project.id} tools={tools} />
          ) : (
            <div className="rounded-lg border border-dashed border-stone-300 p-8 text-center text-sm text-stone-600">
              No tools yet. Upload a spec to generate them.
            </div>
          )}
        </div>
      </section>

      <section className="mt-8 rounded-xl border border-stone-200 bg-white p-6">
        <h2 className="text-lg font-medium">Personal data masking</h2>
        <p className="mt-1 text-sm text-stone-600">
          Agent Gate checks every API response before an AI assistant sees it and masks personal data. Add rules to show a
          field that is safe to share, or to mask or remove one that the defaults miss.
        </p>
        <div className="mt-4">
          <MaskingSettings
            projectId={project.id}
            rules={maskingPolicy.rules}
            toolNames={[...new Set(tools.map((t) => t.name))].sort()}
          />
        </div>
      </section>

      <section className="mt-8 rounded-xl border border-stone-200 bg-white p-6">
        <h2 className="text-lg font-medium">How your API knows the user</h2>
        <p className="mt-1 text-sm text-stone-600">
          Every tool call to your API carries a short-lived token signed by Agent Gate that says which of your users it is
          for. Check it in your API before you answer.
        </p>
        <div className="mt-4">
          <UpstreamAuthSettings
            projectId={project.id}
            mode={project.upstream_auth_mode}
            staticHeader={staticHeader ? { name: staticHeader.name, createdAt: staticHeader.created_at } : null}
            gatewayUrl={gatewayUrl.replace(/\/$/, "")}
            audience={audienceFor(project.upstream_base_url)}
            slug={project.slug}
          />
        </div>
      </section>

      <section className="mt-8 rounded-xl border border-stone-200 bg-white p-6">
        <h2 className="text-lg font-medium">End-user sign-in</h2>
        <p className="mt-1 text-sm text-stone-600">
          When someone connects an AI assistant, Agent Gate sends them to sign in the way they already do with you: through
          your sign-in provider, or through your own app with a short signed token. Agent Gate never sees their password.
        </p>
        <div className="mt-4">
          <SignInSettings
            projectId={project.id}
            slug={project.slug}
            authUrl={authUrl}
            connector={connector}
            secretCreatedAt={secretCreatedAt}
            oidcSecretCreatedAt={oidcSecretCreatedAt}
          />
        </div>
      </section>

      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        <Link
          href={`/dashboard/projects/${project.id}/audit`}
          className="rounded-xl border border-stone-200 bg-white p-5 hover:border-stone-400"
        >
          <h2 className="font-medium">Audit log →</h2>
          <p className="mt-2 text-sm text-stone-600">Every tool call with assistant, user, result and masked personal data counts.</p>
        </Link>
        {LATER.map((s) => (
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

/** The assertion's `aud`: the origin of the API base URL. */
function audienceFor(baseUrl: string | null): string | null {
  if (!baseUrl) return null;
  try {
    return new URL(baseUrl).origin;
  } catch {
    return null;
  }
}
