import "server-only";
import { authInternalUrl } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

/**
 * Calls apps/auth's internal API as the signed-in console user. apps/auth
 * verifies the access token with Supabase and checks project membership;
 * the console itself never holds the encryption key (ADR-2).
 */
export async function callAuthInternal(path: string, init: { method: string; body?: unknown }) {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return { ok: false as const, status: 401, data: null };
  const res = await fetch(`${authInternalUrl.replace(/\/$/, "")}/internal/${path}`, {
    method: init.method,
    headers: { authorization: `Bearer ${session.access_token}`, "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { ok: res.ok, status: res.status, data };
}
