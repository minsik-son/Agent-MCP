"use client";

import { useActionState } from "react";
import { DATA_REGIONS } from "@/lib/database.types";
import { createProject } from "./actions";

const input = "mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2";

export function ProjectForm() {
  const [state, action, pending] = useActionState(createProject, undefined);

  return (
    <form action={action} className="mt-8 max-w-lg space-y-5">
      <label className="block text-sm">
        <span className="font-medium">Name</span>
        <input name="name" required maxLength={80} placeholder="Maple Shop" className={input} />
      </label>
      <label className="block text-sm">
        <span className="font-medium">Slug</span>
        <span className="ml-2 text-stone-500">optional, used in your MCP URL</span>
        <input name="slug" placeholder="maple-shop" className={input} />
      </label>
      <label className="block text-sm">
        <span className="font-medium">API base URL</span>
        <input name="upstream_base_url" type="url" placeholder="https://api.example.com" className={input} />
      </label>
      <label className="block text-sm">
        <span className="font-medium">Data region</span>
        <select name="data_region" defaultValue="ca" className={input}>
          {DATA_REGIONS.map((r) => (
            <option key={r.value} value={r.value} disabled={!r.available}>
              {r.label}
            </option>
          ))}
        </select>
      </label>

      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}

      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-60"
      >
        {pending ? "Creating…" : "Create project"}
      </button>
    </form>
  );
}
