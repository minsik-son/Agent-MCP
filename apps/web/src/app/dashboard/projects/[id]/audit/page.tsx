import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";

const PAGE_SIZE = 50;
const STATUSES = ["ok", "denied", "error"] as const;

interface AuditRow {
  id: number;
  created_at: string;
  end_user_id: string | null;
  client_id: string | null;
  tool_name: string;
  status: (typeof STATUSES)[number];
  reason: string | null;
  http_status: number | null;
  latency_ms: number | null;
  masked_counts: Record<string, number>;
}

const REASON_LABEL: Record<string, string> = {
  tool_not_granted: "Tool not allowed by the user",
  unknown_tool: "Unknown tool",
  invalid_arguments: "Invalid arguments",
  no_base_url: "No API base URL",
  credentials_failed: "Could not sign the request",
  upstream_http_error: "API returned an error",
  upstream_unreachable: "API unreachable",
  upstream_timeout: "API timed out",
  upstream_redirect: "API redirected",
  upstream_too_large: "Response too large",
  upstream_url_blocked: "API URL blocked",
  masking_failed: "Withheld: masking failed",
  internal_error: "Gateway error",
  rate_limited: "Rate limited",
};

const STATUS_CLASS: Record<AuditRow["status"], string> = {
  ok: "bg-green-50 text-green-700",
  denied: "bg-amber-50 text-amber-700",
  error: "bg-red-50 text-red-700",
};

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
const inputClass = "mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm";

export default async function AuditPage({ params, searchParams }: PageProps<"/dashboard/projects/[id]/audit">) {
  const { id } = await params;
  const sp = await searchParams;
  const filters = {
    user: one(sp.user),
    tool: one(sp.tool),
    status: STATUSES.find((s) => s === one(sp.status)) ?? "",
    before: one(sp.before),
  };
  const { supabase } = await requireUser();

  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).neq("status", "deleted").maybeSingle();
  if (!project) notFound();

  // The user filter is the business's own user ID (external_subject).
  let endUserId: string | null = null;
  if (filters.user) {
    const { data } = await supabase.from("end_users").select("id").eq("project_id", id).eq("external_subject", filters.user).maybeSingle();
    endUserId = data?.id ?? "00000000-0000-0000-0000-000000000000";
  }

  let query = supabase
    .from("audit_logs")
    .select("id, created_at, end_user_id, client_id, tool_name, status, reason, http_status, latency_ms, masked_counts")
    .eq("project_id", id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(PAGE_SIZE + 1);
  if (endUserId) query = query.eq("end_user_id", endUserId);
  if (filters.tool) query = query.eq("tool_name", filters.tool);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.before && !Number.isNaN(Date.parse(filters.before))) query = query.lt("created_at", filters.before);
  const { data: rowData } = await query;
  const all = (rowData ?? []) as AuditRow[];
  const rows = all.slice(0, PAGE_SIZE);
  const hasMore = all.length > PAGE_SIZE;

  const [{ data: toolData }, { data: userData }] = await Promise.all([
    supabase.from("tools").select("name").eq("project_id", id).order("name"),
    rows.some((r) => r.end_user_id)
      ? supabase
          .from("end_users")
          .select("id, external_subject")
          .in("id", [...new Set(rows.map((r) => r.end_user_id).filter((v): v is string => Boolean(v)))])
      : Promise.resolve({ data: [] as { id: string; external_subject: string }[] }),
  ]);
  const toolNames = [...new Set(((toolData ?? []) as { name: string }[]).map((t) => t.name))];
  const subjects = new Map(((userData ?? []) as { id: string; external_subject: string }[]).map((u) => [u.id, u.external_subject]));

  const nextHref = () => {
    const q = new URLSearchParams();
    if (filters.user) q.set("user", filters.user);
    if (filters.tool) q.set("tool", filters.tool);
    if (filters.status) q.set("status", filters.status);
    q.set("before", rows.at(-1)!.created_at);
    return `?${q.toString()}`;
  };

  return (
    <>
      <Link href={`/dashboard/projects/${id}`} className="text-sm text-stone-500 hover:text-stone-900">
        ← {project.name}
      </Link>
      <h1 className="mt-4 text-2xl font-semibold">Audit log</h1>
      <p className="mt-1 text-sm text-stone-600">
        Every tool call an AI assistant made through Agent Gate. Arguments and response data are never stored, only what
        happened and how many personal data values were masked.
      </p>

      <form method="get" className="mt-6 grid gap-3 rounded-xl border border-stone-200 bg-white p-4 text-sm sm:grid-cols-4">
        <label className="block">
          <span className="text-stone-600">User ID</span>
          <input name="user" defaultValue={filters.user} placeholder="Your user ID" className={inputClass} />
        </label>
        <label className="block">
          <span className="text-stone-600">Tool</span>
          <select name="tool" defaultValue={filters.tool} className={inputClass}>
            <option value="">All tools</option>
            {toolNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-stone-600">Result</span>
          <select name="status" defaultValue={filters.status} className={inputClass}>
            <option value="">All results</option>
            <option value="ok">OK</option>
            <option value="denied">Denied</option>
            <option value="error">Error</option>
          </select>
        </label>
        <div className="flex items-end gap-2">
          <button type="submit" className="rounded-md bg-stone-900 px-3 py-1.5 text-white">
            Filter
          </button>
          <Link href={`/dashboard/projects/${id}/audit`} className="px-2 py-1.5 text-stone-500 hover:text-stone-900">
            Clear
          </Link>
        </div>
      </form>

      <div className="mt-4 overflow-x-auto rounded-xl border border-stone-200 bg-white">
        {rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-stone-600">No tool calls match these filters yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-stone-200 text-stone-500">
              <tr>
                <th className="px-4 py-2 font-normal">Time</th>
                <th className="px-4 py-2 font-normal">User ID</th>
                <th className="px-4 py-2 font-normal">Assistant</th>
                <th className="px-4 py-2 font-normal">Tool</th>
                <th className="px-4 py-2 font-normal">Result</th>
                <th className="px-4 py-2 font-normal">HTTP</th>
                <th className="px-4 py-2 font-normal">Time taken</th>
                <th className="px-4 py-2 font-normal">Masked</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-4 py-2">{new Date(r.created_at).toLocaleString("en-CA")}</td>
                  <td className="px-4 py-2 font-mono text-xs">{(r.end_user_id && subjects.get(r.end_user_id)) ?? "—"}</td>
                  <td className="max-w-40 truncate px-4 py-2 text-xs" title={r.client_id ?? undefined}>
                    {r.client_id ?? "—"}
                  </td>
                  <td className="px-4 py-2 font-mono text-xs">{r.tool_name}</td>
                  <td className="px-4 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[r.status]}`}>{r.status}</span>
                    {r.reason && <span className="ml-2 text-xs text-stone-500">{REASON_LABEL[r.reason] ?? r.reason}</span>}
                  </td>
                  <td className="px-4 py-2">{r.http_status ?? "—"}</td>
                  <td className="px-4 py-2">{r.latency_ms != null ? `${r.latency_ms} ms` : "—"}</td>
                  <td className="px-4 py-2 text-xs">{maskedSummary(r.masked_counts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {hasMore && (
        <div className="mt-4 text-right">
          <Link href={nextHref()} className="text-sm text-stone-600 underline hover:text-stone-900">
            Older calls →
          </Link>
        </div>
      )}
    </>
  );
}

function maskedSummary(counts: Record<string, number>): string {
  const parts = Object.entries(counts ?? {})
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => `${kind === "krRrn" ? "rrn" : kind} ${n}`);
  return parts.length ? parts.join(", ") : "—";
}
