import type { ToolRow } from "@/lib/database.types";
import { enableReadTools, setToolEnabled } from "./actions";

const METHOD_COLORS: Record<string, string> = {
  GET: "bg-sky-100 text-sky-800",
  POST: "bg-green-100 text-green-800",
  PUT: "bg-amber-100 text-amber-800",
  PATCH: "bg-amber-100 text-amber-800",
  DELETE: "bg-red-100 text-red-800",
};

export function ToolList({ projectId, tools }: { projectId: string; tools: ToolRow[] }) {
  const enabledCount = tools.filter((t) => t.enabled).length;
  const hasDisabledRead = tools.some((t) => t.access === "read" && !t.enabled && !t.needs_review);

  return (
    <div>
      <div className="flex items-center justify-between">
        <p className="text-sm text-stone-600">
          {enabledCount} of {tools.length} tools are on. Agents only see tools that are on.
        </p>
        {hasDisabledRead && (
          <form action={enableReadTools.bind(null, projectId)}>
            <button type="submit" className="rounded-md border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-100">
              Turn on all read-only tools
            </button>
          </form>
        )}
      </div>

      <ul className="mt-4 divide-y divide-stone-200 rounded-lg border border-stone-200">
        {tools.map((t) => (
          <li key={t.id} className="flex items-start justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium">{t.name}</span>
                <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${METHOD_COLORS[t.method] ?? "bg-stone-100"}`}>
                  {t.method}
                </span>
                <span className="font-mono text-xs text-stone-500">{t.path}</span>
                {t.needs_review && (
                  <span
                    className="rounded-full bg-red-50 px-2 py-0.5 text-xs text-red-800"
                    title="The endpoint or parameters changed in the latest spec. Check it before turning it back on."
                  >
                    needs review
                  </span>
                )}
                {t.access === "write" && (
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">changes data</span>
                )}
              </div>
              {t.description && <p className="mt-1 line-clamp-2 text-sm text-stone-600">{t.description}</p>}
            </div>
            <form action={setToolEnabled.bind(null, projectId, t.id, !t.enabled)}>
              <button
                type="submit"
                aria-pressed={t.enabled}
                aria-label={`${t.enabled ? "Turn off" : "Turn on"} ${t.name}`}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${t.enabled ? "bg-green-600" : "bg-stone-300"}`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${t.enabled ? "left-5.5" : "left-0.5"}`}
                />
              </button>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}
