"use client";

import { useActionState, useState } from "react";
import { createHandoffSecret, saveSignIn, type SecretState, type SignInState } from "./actions";

export interface SignInSettingsProps {
  projectId: string;
  slug: string;
  authUrl: string;
  connector: { connect_url: string | null; handoff_alg: "HS256" | "ES256" | null; handoff_jwks_url: string | null } | null;
  secretCreatedAt: string | null;
}

export function SignInSettings({ projectId, slug, authUrl, connector, secretCreatedAt }: SignInSettingsProps) {
  const [alg, setAlg] = useState(connector?.handoff_alg ?? "HS256");
  const [saveState, save, saving] = useActionState<SignInState, FormData>(saveSignIn.bind(null, projectId), undefined);
  const [secretState, createSecret, creating] = useActionState<SecretState>(createHandoffSecret.bind(null, projectId), undefined);
  const issuer = authUrl.replace(/\/$/, "");

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <form action={save} className="space-y-4">
        <label className="block text-sm">
          <span className="text-stone-600">Connect URL</span>
          <input
            name="connect_url"
            type="url"
            required
            defaultValue={connector?.connect_url ?? ""}
            placeholder="https://app.example.com/agent-gate/connect"
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm"
          />
          <span className="mt-1 block text-xs text-stone-500">A page in your app that requires your users to be signed in.</span>
        </label>
        <fieldset className="text-sm">
          <legend className="text-stone-600">How you sign the handoff</legend>
          <label className="mt-1 flex items-center gap-2">
            <input type="radio" name="handoff_alg" value="HS256" checked={alg === "HS256"} onChange={() => setAlg("HS256")} />
            Shared secret (HS256)
          </label>
          <label className="mt-1 flex items-center gap-2">
            <input type="radio" name="handoff_alg" value="ES256" checked={alg === "ES256"} onChange={() => setAlg("ES256")} />
            Your own key pair (ES256 + JWKS URL)
          </label>
        </fieldset>
        {alg === "ES256" && (
          <label className="block text-sm">
            <span className="text-stone-600">JWKS URL</span>
            <input
              name="handoff_jwks_url"
              type="url"
              required
              defaultValue={connector?.handoff_jwks_url ?? ""}
              placeholder="https://app.example.com/.well-known/jwks.json"
              className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm"
            />
          </label>
        )}
        <div className="flex items-center gap-3">
          <button type="submit" disabled={saving} className="rounded-md bg-stone-900 px-3 py-1.5 text-sm text-white disabled:opacity-60">
            Save
          </button>
          {saveState?.saved && <span className="text-sm text-green-700">Saved</span>}
          {saveState?.error && <span className="text-sm text-red-600">{saveState.error}</span>}
        </div>

        {alg === "HS256" && (
          <div className="rounded-md border border-stone-200 p-3 text-sm">
            <p className="text-stone-600">
              Signing secret: {secretCreatedAt ? `created ${new Date(secretCreatedAt).toLocaleString("en-CA")}` : "not created yet"}
            </p>
            {secretState?.secret ? (
              <div className="mt-2">
                <p className="font-medium text-amber-800">Copy this secret now. It will not be shown again.</p>
                <code className="mt-1 block break-all rounded bg-stone-100 p-2 font-mono text-xs">{secretState.secret}</code>
              </div>
            ) : (
              <button
                formAction={createSecret}
                formNoValidate
                disabled={creating}
                className="mt-2 rounded-md border border-stone-300 px-3 py-1.5 hover:bg-stone-100 disabled:opacity-60"
              >
                {secretCreatedAt ? "Replace secret" : "Generate secret"}
              </button>
            )}
            {secretCreatedAt && !secretState?.secret && (
              <p className="mt-1 text-xs text-stone-500">Replacing it stops the old secret from working right away.</p>
            )}
            {secretState?.error && <p className="mt-1 text-red-600">{secretState.error}</p>}
          </div>
        )}
      </form>

      <div className="text-sm text-stone-700">
        <h3 className="font-medium">What your connect page does</h3>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>Make sure the user is signed in to your app.</li>
          <li>
            Sign a JWT with <code>iss</code> = <code>{slug}</code>, <code>aud</code> = <code>{issuer}</code>,{" "}
            <code>sub</code> = your user ID, <code>ag_request</code> = the <code>ag_request</code> query value, and{" "}
            <code>iat</code>, <code>exp</code> (at most 60 seconds later), <code>jti</code>.
          </li>
          <li>
            Redirect to <code className="break-all">{issuer}/handoff/callback?token=&lt;JWT&gt;</code>
          </li>
        </ol>
        <p className="mt-3 rounded-md bg-amber-50 p-2 text-amber-900">
          Use a stable internal ID for <code>sub</code>, not an email address or name. Agent Gate stores it to recognize the
          user next time.
        </p>
      </div>
    </div>
  );
}
