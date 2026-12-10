/** Helpers shared by the HTTP tests. Not used at runtime. */
import { createHash, randomBytes } from "node:crypto";

/** A tiny browser: keeps cookies, follows nothing on its own. */
export class Browser {
  private cookies = new Map<string, string>();
  private readonly base: string;
  constructor(base: string) {
    this.base = base;
  }
  async get(url: string) {
    return this.send(url, {});
  }
  async getWith(url: string, headers: Record<string, string>) {
    return this.send(url, { headers });
  }
  async post(url: string, body = "") {
    return this.send(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  }
  private async send(url: string, init: RequestInit) {
    const res = await fetch(new URL(url, this.base), {
      ...init,
      redirect: "manual",
      headers: { ...(init.headers as Record<string, string>), cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    return res;
  }
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** What a user submits on the consent screen without changing anything: the pre-checked tools and the default duration. */
export function defaultConsentForm(html: string): string {
  const form = new URLSearchParams();
  for (const m of html.matchAll(/<input type="checkbox" name="tool" value="([^"]+)" checked>/g)) form.append("tool", m[1]!);
  const days = /<option value="(\d+)" selected>/.exec(html)?.[1];
  if (days) form.set("days", days);
  const locale = /name="locale" value="(\w+)"/.exec(html)?.[1];
  if (locale) form.set("locale", locale);
  return form.toString();
}

/** Enabled tools for a test project: two read tools and one write tool. */
export const TEST_TOOLS = [
  { id: "00000000-0000-4000-8000-0000000000a1", name: "list_orders", description: "List your orders", access: "read" as const, securityHash: "h1" },
  { id: "00000000-0000-4000-8000-0000000000b2", name: "get_profile", description: "Show your profile", access: "read" as const, securityHash: "h2" },
  { id: "00000000-0000-4000-8000-0000000000c3", name: "cancel_order", description: "Cancel an order", access: "write" as const, securityHash: "h3" },
];
