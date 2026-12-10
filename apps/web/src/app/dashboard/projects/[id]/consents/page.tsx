import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { revokeConsent } from "../actions";

const PAGE_SIZE = 100;

interface ConsentRow {
  id: string;
  status: "active" | "revoked" | "expired" | "superseded";
  scopes: string[];
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_by: "user" | "business" | "client" | "system" | null;
  end_users: { external_subject: string } | null;
  oauth_clients: { client_id: string; client_name: string | null } | null;
  consent_tools: { tools: { name: string } | null }[];
}

const REVOKED_BY: Record<NonNullable<ConsentRow["revoked_by"]>, string> = {
  user: "by the user",
  business: "by your team",
  client: "by the assistant",
  system: "automatically",
};

/** Request time (kept out of the component body for the React purity lint). */
const requestTime = () => Date.now();

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
const inputClass = "mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm";

export default async function ConsentsPage({ params, searchParams }: PageProps<"/dashboard/projects/[id]/consents">) {
  const { id } = await params;
  const sp = await searchParams;
  const user = one(sp.user);
  const showAll = one(sp.show) === "all";
  const { supabase } = await requireUser();

  const { data: project } = await supabase.from("projects").select("id, name, slug").eq("id", id).neq("status", "deleted").maybeSingle();
  if (!project) notFound();

  let endUserId: string | null = null;
  if (user) {
    const { data } = await supabase.from("end_users").select("id").eq("project_id", id).eq("external_subject", user).maybeSingle();
    endUserId = data?.id ?? "00000000-0000-0000-0000-000000000000";
  }

  let query = supabase
    .from("consents")
    .select(
      "id, status, scopes, created_at, expires_at, revoked_at, revoked_by, end_users(external_subject), oauth_clients(client_id, client_name), consent_tools(tools(name))",
    )
    .eq("project_id", id)
    .order("created_at", { ascending: false })
    .limit(PAGE_SIZE);
  const now = requestTime();
  if (!showAll) query = query.eq("status", "active").gt("expires_at", new Date(now).toISOString());
  if (endUserId) query = query.eq("end_user_id", endUserId);
  const { data } = await query;
  const rows = (data ?? []) as unknown as ConsentRow[];

  return (
    <>
      <Link href={`/dashboard/projects/${id}`} className="text-sm text-stone-500 hover:text-stone-900">
        ← {project.name}
      </Link>
      <h1 className="mt-4 text-2xl font-semibold">Consents</h1>
      <p className="mt-1 text-sm text-stone-600">
        Which of your users allowed which AI assistant, for which tools and until when. Turning one off takes effect within 30
        seconds. Your users can also turn off their own connections at{" "}
        <code className="text-xs">/connections?project={project.slug}</code> on the Agent Gate sign-in site.
      </p>

      <form method="get" className="mt-6 grid gap-3 rounded-xl border border-stone-200 bg-white p-4 text-sm sm:grid-cols-3">
        <label className="block">
          <span className="text-stone-600">User ID</span>
          <input name="user" defaultValue={user} placeholder="Your user ID" className={inputClass} />
        </label>
        <label className="block">
          <span className="text-stone-600">Show</span>
          <select name="show" defaultValue={showAll ? "all" : ""} className={inputClass}>
            <option value="">Active only</option>
            <option value="all">All, including ended</option>
          </select>
        </label>
        <div className="flex items-end gap-2">
          <button type="submit" className="rounded-md bg-stone-900 px-3 py-1.5 text-white">
            Filter
          </button>
          <Link href={`/dashboard/projects/${id}/consents`} className="px-2 py-1.5 text-stone-500 hover:text-stone-900">
            Clear
          </Link>
        </div>
      </form>

      <div className="mt-4 overflow-x-auto rounded-xl border border-stone-200 bg-white">
        {rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-stone-600">No consents match these filters yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-stone-200 text-stone-500">
              <tr>
                <th className="px-4 py-2 font-normal">User ID</th>
                <th className="px-4 py-2 font-normal">Assistant</th>
                <th className="px-4 py-2 font-normal">Tools</th>
                <th className="px-4 py-2 font-normal">Allowed</th>
                <th className="px-4 py-2 font-normal">Until</th>
                <th className="px-4 py-2 font-normal">Status</th>
                <th className="px-4 py-2 font-normal" />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((c) => {
                const active = c.status === "active" && Date.parse(c.expires_at) > now;
                const tools = c.consent_tools.flatMap((t) => (t.tools ? [t.tools.name] : [])).sort();
                return (
                  <tr key={c.id}>
                    <td className="px-4 py-2 font-mono text-xs">{c.end_users?.external_subject ?? "—"}</td>
                    <td className="max-w-48 truncate px-4 py-2" title={c.oauth_clients?.client_id}>
                      {c.oauth_clients?.client_name ?? c.oauth_clients?.client_id ?? "—"}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs">
                      {tools.join(", ")}
                      {c.scopes.includes("tools.write") && <span className="ml-1 rounded bg-amber-50 px-1 text-amber-700">write</span>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">{new Date(c.created_at).toLocaleDateString("en-CA")}</td>
                    <td className="whitespace-nowrap px-4 py-2">{new Date(c.expires_at).toLocaleDateString("en-CA")}</td>
                    <td className="px-4 py-2 text-xs">
                      {active ? (
                        <span className="rounded-full bg-green-50 px-2 py-0.5 text-green-700">active</span>
                      ) : c.status === "revoked" ? (
                        <span className="text-stone-500">
                          Turned off {c.revoked_by ? REVOKED_BY[c.revoked_by] : ""}
                          {c.revoked_at ? ` on ${new Date(c.revoked_at).toLocaleDateString("en-CA")}` : ""}
                        </span>
                      ) : (
                        <span className="text-stone-500">{c.status === "active" ? "expired" : c.status}</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {active && (
                        <form action={revokeConsent.bind(null, id, c.id)}>
                          <button type="submit" className="text-xs text-stone-500 underline hover:text-red-600">
                            Turn off
                          </button>
                        </form>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
