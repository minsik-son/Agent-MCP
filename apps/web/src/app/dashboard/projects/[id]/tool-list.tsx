import { SUBJECT_PARAM_NAMES, toAgentTool } from "@agent-gate/core";
import type { ToolRow } from "@/lib/database.types";
import { enableReadTools, setBoundParam, setToolEnabled } from "./actions";

const METHOD_COLORS: Record<string, string> = {
  GET: "bg-info-soft text-info",
  POST: "bg-ok-soft text-ok",
  PUT: "bg-warn-soft text-warn",
  PATCH: "bg-warn-soft text-warn",
  DELETE: "bg-danger-soft text-danger",
};

export function ToolList({ projectId, tools }: { projectId: string; tools: ToolRow[] }) {
  const enabledCount = tools.filter((t) => t.enabled).length;
  const hasDisabledRead = tools.some((t) => t.access === "read" && !t.enabled && !t.needs_review);

  return (
    <div>
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted">
          {enabledCount} of {tools.length} tools are on. Agents only see tools that are on.
        </p>
        {hasDisabledRead && (
          <form action={enableReadTools.bind(null, projectId)}>
            <button type="submit" className="rounded-md border border-line-strong px-3 py-1.5 text-sm hover:bg-hover">
              Turn on all read-only tools
            </button>
          </form>
        )}
      </div>

      <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
        {tools.map((t) => (
          <li key={t.id} className="flex items-start justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium">{t.name}</span>
                <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${METHOD_COLORS[t.method] ?? "bg-surface-2"}`}>
                  {t.method}
                </span>
                <span className="font-mono text-xs text-subtle">{t.path}</span>
                {t.needs_review && (
                  <span
                    className="rounded-full bg-danger-soft px-2 py-0.5 text-xs text-danger"
                    title="The endpoint or parameters changed in the latest spec. Check it before turning it back on."
                  >
                    needs review
                  </span>
                )}
                {t.access === "write" && (
                  <span className="rounded-full bg-warn-soft px-2 py-0.5 text-xs text-warn">changes data</span>
                )}
              </div>
              {t.description && <p className="mt-1 line-clamp-2 text-sm text-muted">{t.description}</p>}
              <UserIdParams projectId={projectId} tool={t} />
              <AgentPreview tool={t} />
            </div>
            <form action={setToolEnabled.bind(null, projectId, t.id, !t.enabled)}>
              <button
                type="submit"
                aria-pressed={t.enabled}
                aria-label={`${t.enabled ? "Turn off" : "Turn on"} ${t.name}`}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${t.enabled ? "bg-ok" : "bg-line-strong"}`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow transition-all ${t.enabled ? "left-5.5" : "left-0.5"}`}
                />
              </button>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * ADR-14: parameters that should always be the signed-in user's own ID. Names
 * like userId are suggested; the business confirms each one.
 */
function UserIdParams({ projectId, tool }: { projectId: string; tool: ToolRow }) {
  const params = tool.binding?.params ?? [];
  const bound = new Set((tool.bound_params ?? []).map((b) => b.arg));
  const suggested = params.filter((p) => SUBJECT_PARAM_NAMES.includes(p.name) && !bound.has(p.arg));
  if (!params.length) return null;
  return (
    <details className="mt-2 text-sm" open={suggested.length > 0}>
      <summary className="cursor-pointer text-subtle hover:text-fg">
        User ID parameters
        {bound.size > 0 && <span className="ml-2 rounded-full bg-ok-soft px-2 py-0.5 text-xs text-ok">{bound.size} filled by Vestibule</span>}
        {suggested.length > 0 && <span className="ml-2 rounded-full bg-warn-soft px-2 py-0.5 text-xs text-warn">check {suggested.length}</span>}
      </summary>
      <p className="mt-2 text-xs text-subtle">
        A parameter filled by Vestibule always gets the signed-in user&apos;s ID. Agents can&apos;t see or change it.
      </p>
      <ul className="mt-2 space-y-1">
        {params.map((p) => {
          const isBound = bound.has(p.arg);
          return (
            <li key={p.arg} className="flex items-center justify-between gap-3">
              <span>
                <span className="font-mono">{p.name}</span> <span className="text-xs text-subtle">({p.in})</span>
                {!isBound && SUBJECT_PARAM_NAMES.includes(p.name) && <span className="ml-2 text-xs text-warn">Looks like a user ID</span>}
              </span>
              <form action={setBoundParam.bind(null, projectId, tool.id, p.arg, !isBound)}>
                <button type="submit" className="rounded-md border border-line-strong px-2 py-0.5 text-xs hover:bg-hover">
                  {isBound ? "Let the agent set it" : "Fill with user ID"}
                </button>
              </form>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** Shows the tool exactly as agents receive it in tools/list (ADR-8). */
function AgentPreview({ tool }: { tool: ToolRow }) {
  const view = toAgentTool({
    ...tool,
    inputSchema: tool.input_schema ?? { type: "object" },
    boundParams: tool.bound_params ?? [],
  });
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-subtle hover:text-fg">What agents see</summary>
      <div className="mt-2 space-y-2 rounded-md bg-surface-2 p-3">
        <p>
          <span className="text-xs uppercase tracking-wide text-subtle">Name</span>
          <br />
          <span className="font-mono">{view.name}</span>
        </p>
        <p>
          <span className="text-xs uppercase tracking-wide text-subtle">Description</span>
          <br />
          <span className="whitespace-pre-wrap">{view.description}</span>
        </p>
        <div>
          <span className="text-xs uppercase tracking-wide text-subtle">Input schema</span>
          <pre className="mt-1 max-h-64 overflow-auto rounded bg-surface p-2 font-mono text-xs">
            {JSON.stringify(view.inputSchema, null, 2)}
          </pre>
        </div>
      </div>
    </details>
  );
}
