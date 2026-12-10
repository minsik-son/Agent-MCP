"use client";

import { useActionState, useState } from "react";
import { saveUpstreamAuth, type SignInState } from "./actions";

type Mode = "assertion_bearer" | "assertion_header";

export interface UpstreamAuthSettingsProps {
  projectId: string;
  mode: Mode;
  staticHeader: { name: string; createdAt: string } | null;
  gatewayUrl: string;
  /** Origin of the API base URL (the token's `aud`), when set. */
  audience: string | null;
  slug: string;
}

const inputClass = "mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm";

export function UpstreamAuthSettings({ projectId, mode: savedMode, staticHeader, gatewayUrl, audience, slug }: UpstreamAuthSettingsProps) {
  const [mode, setMode] = useState<Mode>(savedMode);
  const [state, save, saving] = useActionState<SignInState, FormData>(saveUpstreamAuth.bind(null, projectId), undefined);
  const headerName = mode === "assertion_bearer" ? "Authorization: Bearer <token>" : "Agent-Gate-Assertion: <token>";

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <form action={save} className="space-y-4">
        <fieldset className="text-sm">
          <legend className="text-stone-600">Where the token goes</legend>
          <label className="mt-1 flex items-center gap-2">
            <input type="radio" name="mode" value="assertion_bearer" checked={mode === "assertion_bearer"} onChange={() => setMode("assertion_bearer")} />
            <code>Authorization</code> header (default)
          </label>
          <label className="mt-1 flex items-center gap-2">
            <input type="radio" name="mode" value="assertion_header" checked={mode === "assertion_header"} onChange={() => setMode("assertion_header")} />
            <code>Agent-Gate-Assertion</code> header, plus an API key header
          </label>
        </fieldset>

        {mode === "assertion_header" && (
          <div className="space-y-3 rounded-md border border-stone-200 p-3 text-sm">
            <p className="text-stone-600">
              API key header:{" "}
              {staticHeader ? (
                <>
                  <code>{staticHeader.name}</code>, saved {new Date(staticHeader.createdAt).toLocaleString("en-CA")}
                </>
              ) : (
                "none"
              )}
            </p>
            <label className="block">
              <span className="text-stone-600">Header name</span>
              <input name="header_name" defaultValue={staticHeader?.name ?? ""} placeholder="X-Api-Key" className={inputClass} />
            </label>
            <label className="block">
              <span className="text-stone-600">Header value</span>
              <input
                name="header_value"
                type="password"
                autoComplete="off"
                placeholder={staticHeader ? "Saved. Leave blank to keep it." : ""}
                className={inputClass}
              />
              <span className="mt-1 block text-xs text-stone-500">Stored encrypted. It is never shown again.</span>
            </label>
            {staticHeader && (
              <label className="flex items-center gap-2">
                <input type="checkbox" name="remove_header" value="1" /> Remove the API key header
              </label>
            )}
          </div>
        )}

        <div className="flex items-center gap-3">
          <button type="submit" disabled={saving} className="rounded-md bg-stone-900 px-3 py-1.5 text-sm text-white disabled:opacity-60">
            Save
          </button>
          {state?.saved && <span className="text-sm text-green-700">Saved</span>}
          {state?.error && <span className="text-sm text-red-600">{state.error}</span>}
        </div>
      </form>

      <div className="text-sm text-stone-700">
        <h3 className="font-medium">Check the token in your API</h3>
        <p className="mt-2">
          Each call sends <code className="break-all">{headerName}</code>. Verify it as a JWT:
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Keys: <code className="break-all">{gatewayUrl}/.well-known/jwks.json</code> (ES256)
          </li>
          <li>
            <code>iss</code> = <code className="break-all">{gatewayUrl}</code>
          </li>
          <li>
            <code>aud</code> = <code className="break-all">{audience ?? "your API base URL's origin"}</code>
          </li>
          <li>
            <code>typ</code> header = <code>agent-gate+jwt</code>, and it expires within 60 seconds
          </li>
          <li>
            <code>sub</code> = your user ID (from your sign-in). Use it to decide whose data to return.
          </li>
        </ul>
        <p className="mt-2 text-stone-600">
          It also carries <code>project</code> (<code>{slug}</code>), <code>tool</code>, <code>client_id</code> and{" "}
          <code>consent_id</code>.
        </p>
      </div>
    </div>
  );
}
