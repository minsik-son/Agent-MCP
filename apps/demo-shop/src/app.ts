/**
 * Maple Tea Co., a demo store that uses Agent Gate (PR-16).
 *
 *   GET  /                      the customer's orders (after sign-in)
 *   GET  /login, POST /login    the shop's own sign-in (demo passwords)
 *   GET  /agent-gate/connect    Agent Gate's connect URL: signed handoff (ADR-1)
 *   GET  /openapi.json          the spec to upload to the console
 *   /api/*                      the API the gateway calls, with a user assertion (ADR-2)
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import type { JWTVerifyGetKey } from "jose";
import { AssertionError, createAssertionVerifier } from "./assertion.ts";
import type { DemoConfig } from "./config.ts";
import { CUSTOMERS, seedOrders, type Customer, type Order } from "./data.ts";
import type { HandoffSigner } from "./handoff.ts";
import { openApiDocument } from "./openapi.ts";

export interface DemoDeps {
  /** The gateway's public keys. */
  gatewayJwks: JWTVerifyGetKey;
  handoff: HandoffSigner | null;
  now?: () => number;
}

const SESSION_COOKIE = "maple_session";
const SESSION_TTL_MS = 8 * 60 * 60_000;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const sameString = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} · Maple Tea Co.</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:#1f2937}header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e5e7eb;margin-bottom:1.5rem}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.4rem;border-bottom:1px solid #e5e7eb}label{display:block;margin:.75rem 0 .25rem}input{padding:.5rem;width:100%;max-width:320px}button{padding:.5rem 1rem;margin-top:1rem;cursor:pointer}.muted{color:#6b7280}.error{color:#b91c1c}code{background:#f3f4f6;padding:0 .25rem}</style></head>
<body><header><h2>🍁 Maple Tea Co.</h2><span class="muted">Demo store for Agent Gate</span></header>${body}</body></html>`;
}

function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Only same-site paths: the sign-in page must not become an open redirect. */
const safeNext = (v: unknown) => (typeof v === "string" && v.startsWith("/") && !v.startsWith("//") && !v.includes("\\") ? v : "/");

export function createDemoApp(config: DemoConfig, deps: DemoDeps) {
  const now = deps.now ?? Date.now;
  const orders = seedOrders();
  const sessions = new Map<string, { customerId: string; expiresAt: number }>();
  /** Idempotency-Key → the response it produced (the gateway sends the approval id). */
  const idempotent = new Map<string, { status: number; body: unknown }>();
  const verify = createAssertionVerifier({
    jwks: deps.gatewayJwks,
    issuer: config.GATEWAY_ISSUER,
    audience: new URL(config.PUBLIC_URL).origin,
    now,
  });
  const secure = config.PUBLIC_URL.startsWith("https://");

  const app = express();
  app.disable("x-powered-by");
  const form = express.urlencoded({ extended: false, limit: "4kb" });

  const customerFor = (req: Request): Customer | null => {
    const id = cookies(req)[SESSION_COOKIE];
    const s = id && id.length < 100 ? sessions.get(hash(id)) : undefined;
    if (!s || s.expiresAt <= now()) return null;
    return CUSTOMERS.find((c) => c.id === s.customerId) ?? null;
  };

  // Browsers apply form-action to every redirect after a form post: signing in on the
  // connect flow ends at Agent Gate's handoff callback, so its origin must be allowed.
  const formAction = `'self' ${new URL(config.AUTH_ISSUER).origin}`;
  app.use((req, res, next) => {
    if (!req.path.startsWith("/api/")) {
      res.set("cache-control", "no-store");
      res.set("x-frame-options", "DENY");
      res.set("content-security-policy", `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'`);
    }
    next();
  });

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/", (req, res) => {
    const c = customerFor(req);
    if (!c) {
      res.type("html").send(
        page("Welcome", `<h1>Welcome</h1><p>Sign in to see your orders.</p><p><a href="/login">Sign in</a></p><p class="muted">The API spec for Agent Gate is at <a href="/openapi.json">/openapi.json</a>.</p>`),
      );
      return;
    }
    const rows = orders
      .filter((o) => o.customerId === c.id)
      .map((o) => `<tr><td>${escapeHtml(o.id)}</td><td>${escapeHtml(o.placedAt.slice(0, 10))}</td><td>${escapeHtml(o.status)}</td><td>$${o.total.toFixed(2)}</td></tr>`)
      .join("");
    res.type("html").send(
      page(
        "Your orders",
        `<h1>Hi, ${escapeHtml(c.name.split(" ")[0]!)}</h1><h3>Your orders</h3><table><tr><th>Order</th><th>Placed</th><th>Status</th><th>Total</th></tr>${rows}</table>
<form method="post" action="/logout"><button type="submit">Sign out</button></form>`,
      ),
    );
  });

  const loginPage = (next: string, error?: string) =>
    page(
      "Sign in",
      `<h1>Sign in</h1>${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/login"><input type="hidden" name="next" value="${escapeHtml(next)}">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button></form>
<p class="muted">Demo accounts: ${CUSTOMERS.map((c) => `<code>${escapeHtml(c.email)}</code> / <code>${escapeHtml(c.password)}</code>`).join(", ")}</p>`,
    );

  app.get("/login", (req, res) => {
    res.type("html").send(loginPage(safeNext(req.query.next)));
  });

  app.post("/login", form, (req, res) => {
    const next = safeNext(req.body?.next);
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const password = String(req.body?.password ?? "");
    const c = CUSTOMERS.find((x) => x.email === email);
    if (!c || !sameString(password, c.password)) {
      res.status(401).type("html").send(loginPage(next, "That email and password do not match."));
      return;
    }
    const id = randomBytes(32).toString("base64url");
    sessions.set(hash(id), { customerId: c.id, expiresAt: now() + SESSION_TTL_MS });
    res.cookie(SESSION_COOKIE, id, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: SESSION_TTL_MS });
    res.redirect(303, next);
  });

  app.post("/logout", (req, res) => {
    const id = cookies(req)[SESSION_COOKIE];
    if (id) sessions.delete(hash(id));
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.redirect(303, "/");
  });

  // ADR-1: Agent Gate sends the browser here with ?ag_request=<id>. Sign in first, then hand back.
  app.get("/agent-gate/connect", async (req, res) => {
    const agRequest = typeof req.query.ag_request === "string" ? req.query.ag_request : "";
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(agRequest)) {
      res.status(400).type("html").send(page("Link not valid", `<h1>This link is not valid</h1><p>Start again from your AI assistant.</p>`));
      return;
    }
    if (!deps.handoff) {
      res.status(503).type("html").send(page("Not set up", `<h1>Not set up yet</h1><p>Set DEMO_HANDOFF_SECRET or DEMO_HANDOFF_JWKS.</p>`));
      return;
    }
    const c = customerFor(req);
    if (!c) {
      res.redirect(303, `/login?next=${encodeURIComponent(req.originalUrl)}`);
      return;
    }
    // The customer id, never the email, becomes the user's identity in Agent Gate.
    const token = await deps.handoff.sign({ sub: c.id, agRequest });
    res.redirect(303, `${config.AUTH_ISSUER}/handoff/callback?token=${encodeURIComponent(token)}`);
  });

  // ES256 handoff: the keys to put in the console as the JWKS URL.
  app.get("/.well-known/jwks.json", async (_req, res) => {
    res.set("cache-control", "public, max-age=300");
    res.json(deps.handoff ? await deps.handoff.publicJwks() : { keys: [] });
  });

  app.get("/openapi.json", (_req, res) => {
    res.set("access-control-allow-origin", "*");
    res.json(openApiDocument(config.PUBLIC_URL));
  });

  // ADR-2: every API call carries the gateway's assertion; `sub` is the customer.
  const api = express.Router();
  api.use(express.json({ limit: "16kb" }));
  api.use(async (req: Request, res: Response, next: NextFunction) => {
    if (config.API_KEY && !sameString(req.get("x-api-key") ?? "", config.API_KEY)) {
      res.status(401).json({ error: "invalid_api_key" });
      return;
    }
    const bearer = /^Bearer (.+)$/i.exec(req.get("authorization") ?? "")?.[1];
    const token = bearer ?? req.get("agent-gate-assertion");
    if (!token) {
      res.status(401).json({ error: "missing_assertion" });
      return;
    }
    try {
      const assertion = await verify(token);
      const customer = CUSTOMERS.find((c) => c.id === assertion.sub);
      if (!customer) {
        res.status(401).json({ error: "unknown_customer" });
        return;
      }
      res.locals.customer = customer;
      res.locals.requestId = assertion.jti;
      next();
    } catch (e) {
      if (!(e instanceof AssertionError)) throw e;
      res.status(401).json({ error: "invalid_assertion", reason: e.message });
    }
  });

  const mine = (res: Response) => orders.filter((o) => o.customerId === (res.locals.customer as Customer).id);
  const view = ({ customerId: _c, ...o }: Order) => o;
  const newestFirst = (a: Order, b: Order) => b.placedAt.localeCompare(a.placedAt);

  api.get("/me", (_req, res) => {
    const { password: _p, ...c } = res.locals.customer as Customer;
    res.json(c);
  });

  api.get("/orders", (req, res) => {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    res.json({ orders: mine(res).filter((o) => !status || o.status === status).sort(newestFirst).map(view) });
  });

  api.get("/orders/:orderId", (req, res) => {
    // Another customer's order looks exactly like a missing one.
    const o = mine(res).find((x) => x.id === req.params.orderId);
    if (!o) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(view(o));
  });

  api.post("/orders/:orderId/cancel", (req, res) => {
    const key = req.get("idempotency-key");
    const scoped = key ? `${(res.locals.customer as Customer).id}:${key}` : null;
    const replay = scoped ? idempotent.get(scoped) : undefined;
    if (replay) {
      res.status(replay.status).json(replay.body);
      return;
    }
    const answer = (status: number, body: unknown) => {
      if (scoped) idempotent.set(scoped, { status, body });
      res.status(status).json(body);
    };
    const o = mine(res).find((x) => x.id === req.params.orderId);
    if (!o) return answer(404, { error: "not_found" });
    if (o.status !== "processing") return answer(409, { error: "not_cancellable", status: o.status });
    o.status = "cancelled";
    const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 200) : undefined;
    if (reason) o.cancelReason = reason;
    answer(200, view(o));
  });

  api.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "not_found" });
  });
  app.use("/api", api);

  return Object.assign(app, { orders });
}
