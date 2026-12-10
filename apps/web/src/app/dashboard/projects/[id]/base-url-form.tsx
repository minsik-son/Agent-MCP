"use client";

import { useActionState } from "react";
import { updateBaseUrl, type SettingsState } from "./actions";

export function BaseUrlForm({ projectId, value }: { projectId: string; value: string | null }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(
    updateBaseUrl.bind(null, projectId),
    undefined,
  );

  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input
        name="upstream_base_url"
        type="url"
        defaultValue={value ?? ""}
        placeholder="https://api.example.com"
        className="min-w-0 flex-1 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm"
      />
      <button
        type="submit"
        disabled={pending}
        className="rounded-md border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-100 disabled:opacity-60"
      >
        Save
      </button>
      {state?.error && <span className="w-full text-sm text-red-600">{state.error}</span>}
      {state?.saved && <span className="text-sm text-green-700">Saved</span>}
    </form>
  );
}
