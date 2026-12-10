"use client";

import { useActionState } from "react";
import { uploadSpec, type UploadState } from "./actions";

export function SpecUpload({ projectId, hasSpec }: { projectId: string; hasSpec: boolean }) {
  const [state, action, pending] = useActionState<UploadState, FormData>(uploadSpec.bind(null, projectId), undefined);

  return (
    <form action={action} className="space-y-3">
      <p className="text-sm text-stone-600">
        {hasSpec
          ? "Upload a new version to refresh the tools. Tools you switched on stay on."
          : "Upload your OpenAPI 3 spec (JSON or YAML). Each API operation becomes a tool, switched off until you turn it on."}
      </p>
      <input
        type="file"
        name="file"
        accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
        className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-stone-100 file:px-3 file:py-2 file:text-sm hover:file:bg-stone-200"
      />
      <details className="text-sm">
        <summary className="cursor-pointer text-stone-600">Or paste the spec</summary>
        <textarea
          name="source"
          rows={8}
          placeholder="openapi: 3.0.3"
          className="mt-2 w-full rounded-md border border-stone-300 bg-white px-3 py-2 font-mono text-xs"
        />
      </details>

      {state && "error" in state && <p className="text-sm text-red-600">{state.error}</p>}
      {state && "ok" in state && (
        <div className="rounded-md bg-green-50 p-3 text-sm text-green-800">
          <p>
            {state.total} tools ready ({state.added} new{state.removed ? `, ${state.removed} removed` : ""}).
          </p>
          {state.needsReview > 0 && (
            <p className="mt-1 text-amber-800">
              {state.needsReview} {state.needsReview === 1 ? "tool was" : "tools were"} turned off because the
              endpoint or parameters changed. Review and turn {state.needsReview === 1 ? "it" : "them"} back on below.
            </p>
          )}
          {state.warnings.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-amber-800">
              {state.warnings.slice(0, 5).map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-60"
      >
        {pending ? "Reading spec…" : hasSpec ? "Upload new version" : "Upload spec"}
      </button>
    </form>
  );
}
