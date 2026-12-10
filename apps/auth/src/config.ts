import { z } from "zod";

const bool = (fallback: "true" | "false") =>
  z
    .enum(["true", "false"])
    .default(fallback)
    .transform((v) => v === "true");

const list = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined));

const schema = z
  .object({
    NODE_ENV: z.string().default("development"),
    PORT: z.coerce.number().int().positive().default(8788),
    HOST: z.string().default("127.0.0.1"),
    /** The issuer identifier, e.g. https://auth-ca.agentgate.example (no trailing slash). */
    AUTH_ISSUER: z.url().default("http://localhost:8788"),
    /** Public base URL of the gateway; MCP URLs are `${GATEWAY_PUBLIC_URL}/mcp/<slug>`. */
    GATEWAY_PUBLIC_URL: z.url().default("http://localhost:8787"),
    SUPABASE_URL: z.url().optional(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
    /** Private signing keys as a JWKS JSON string. Never stored in the database (T-09). */
    AUTH_JWKS: z.string().optional(),
    /** Comma-separated secrets for signing cookies, newest first. */
    AUTH_COOKIE_KEYS: list,
    /** Development only: a "Continue as test user" login page instead of a real identity connector. */
    DEV_LOGIN_STUB: bool("false"),
    /** Development only: lets CIMD documents live on localhost. */
    ALLOW_PRIVATE_FETCH: bool("false"),
    /** Dynamic Client Registration requests allowed per IP per hour (ADR-3). */
    /** Key-encryption key for project secrets (base64 of 32 bytes). AG_KEK_V2… may be added for rotation. */
    AG_KEK_V1: z.string().optional(),
    DCR_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  })
  .superRefine((c, ctx) => {
    if (c.NODE_ENV !== "production") return;
    if (c.DEV_LOGIN_STUB) ctx.addIssue({ code: "custom", path: ["DEV_LOGIN_STUB"], message: "DEV_LOGIN_STUB is not allowed in production." });
    if (c.ALLOW_PRIVATE_FETCH) ctx.addIssue({ code: "custom", path: ["ALLOW_PRIVATE_FETCH"], message: "ALLOW_PRIVATE_FETCH is not allowed in production." });
    if (!c.AUTH_JWKS) ctx.addIssue({ code: "custom", path: ["AUTH_JWKS"], message: "AUTH_JWKS is required in production." });
    if (!c.AUTH_COOKIE_KEYS?.length) ctx.addIssue({ code: "custom", path: ["AUTH_COOKIE_KEYS"], message: "AUTH_COOKIE_KEYS is required in production." });
    if (!c.AG_KEK_V1 || Buffer.from(c.AG_KEK_V1, "base64").length !== 32) ctx.addIssue({ code: "custom", path: ["AG_KEK_V1"], message: "AG_KEK_V1 (base64, 32 bytes) is required in production." });
    if (!c.AUTH_ISSUER.startsWith("https://")) ctx.addIssue({ code: "custom", path: ["AUTH_ISSUER"], message: "AUTH_ISSUER must be https in production." });
    if (!c.SUPABASE_URL || !c.SUPABASE_SERVICE_ROLE_KEY) ctx.addIssue({ code: "custom", path: ["SUPABASE_URL"], message: "Supabase is required in production." });
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
