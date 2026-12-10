"use client";

import type { PolicyRule } from "@agent-gate/core";
import { useActionState } from "react";
import { addMaskingRule, removeMaskingRule, type MaskingState } from "./actions";

export interface MaskingSettingsProps {
  projectId: string;
  rules: PolicyRule[];
  toolNames: string[];
}

const inputClass = "mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm";

const ACTION_LABEL: Record<PolicyRule["action"], string> = {
  allow: "Show as is",
  mask: "Mask",
  drop: "Remove",
};

export function MaskingSettings({ projectId, rules, toolNames }: MaskingSettingsProps) {
  const [state, add, saving] = useActionState<MaskingState, FormData>(addMaskingRule.bind(null, projectId), undefined);

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_2fr]">
      <div className="space-y-4 text-sm">
        <div className="rounded-md bg-stone-50 p-3 text-stone-600">
          <p className="font-medium text-stone-800">Always on</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>Emails, phone numbers, card numbers, SINs, SSNs and Korean RRNs anywhere in a response.</li>
            <li>
              Any field whose name suggests personal data, such as <code>email</code>, <code>phone</code>,{" "}
              <code>address</code>, <code>date_of_birth</code>, <code>password</code> or <code>token</code>.
            </li>
            <li>If a response cannot be checked, the assistant gets an error instead of the data.</li>
          </ul>
          <p className="mt-2">Card numbers, SINs, SSNs and RRNs stay masked even in fields you mark &ldquo;Show as is&rdquo;.</p>
        </div>

        <form action={add} className="space-y-3">
          <label className="block">
            <span className="text-stone-600">Response field</span>
            <input name="path" required placeholder="orders[*].tracking_number" className={`${inputClass} font-mono`} />
            <span className="mt-1 block text-xs text-stone-500">
              Field names joined by dots. Use <code>[*]</code> for list items and <code>**</code> for any depth, as in{" "}
              <code>**.email</code>.
            </span>
          </label>
          <label className="block">
            <span className="text-stone-600">What to do</span>
            <select name="action" defaultValue="allow" className={inputClass}>
              <option value="allow">Show as is (not masked)</option>
              <option value="mask">Mask the whole field</option>
              <option value="drop">Remove the field from the response</option>
            </select>
          </label>
          <label className="block">
            <span className="text-stone-600">Applies to</span>
            <select name="tool" defaultValue="" className={inputClass}>
              <option value="">All tools</option>
              {toolNames.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" disabled={saving} className="rounded-md bg-stone-900 px-3 py-1.5 text-white disabled:opacity-60">
              Add rule
            </button>
            {state?.saved && <span className="text-green-700">Saved</span>}
            {state?.error && <span className="text-red-600">{state.error}</span>}
          </div>
        </form>
      </div>

      {rules.length > 0 ? (
        <table className="w-full self-start text-left text-sm">
          <thead className="text-stone-500">
            <tr>
              <th className="py-2 font-normal">Field</th>
              <th className="py-2 font-normal">Rule</th>
              <th className="py-2 font-normal">Tool</th>
              <th className="py-2 font-normal" />
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {rules.map((r) => (
              <tr key={`${r.source}:${r.tool ?? ""}:${r.path}`}>
                <td className="py-2 font-mono">{r.path}</td>
                <td className="py-2">{ACTION_LABEL[r.action]}</td>
                <td className="py-2">{r.tool ?? "All tools"}</td>
                <td className="py-2 text-right">
                  {r.source === "spec" ? (
                    <span className="text-xs text-stone-500" title="Set by x-agent-gate-pii in your spec. Change it there.">
                      From spec
                    </span>
                  ) : (
                    <form action={removeMaskingRule.bind(null, projectId, r.path, r.tool ?? "")}>
                      <button type="submit" className="text-xs text-stone-500 underline hover:text-red-600">
                        Remove
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="self-start rounded-lg border border-dashed border-stone-300 p-8 text-center text-sm text-stone-600">
          No field rules yet. Everything above is masked by default.
        </div>
      )}
    </div>
  );
}
