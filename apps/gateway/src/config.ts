import { z } from "zod";

const schema = z
  .object({
    NODE_ENV: z.string().default("development"),
    PORT: z.coerce.number().int().positive().default(8787),
    HOST: z.string().default("127.0.0.1"),
    ALLOWED_HOSTS: z
      .string()
      .optional()
      .transform((v) =>
        v
          ? v
              .split(",")
              .map((h) => h.trim())
              .filter(Boolean)
          : undefined,
      ),
    /** Public base URL: MCP URLs are `${GATEWAY_PUBLIC_URL}/mcp/<slug>`, which is also each token's audience. */
    GATEWAY_PUBLIC_URL: z.url().default("http://localhost:8787"),
    /** apps/auth issuer; access tokens must come from it. */
    AUTH_ISSUER: z.url().default("http://localhost:8788"),
    /** Defaults to `${AUTH_ISSUER}/jwks` (oidc-provider's JWKS route). */
    AUTH_JWKS_URL: z.url().optional(),
    /** Private JWKS for the user assertion (ADR-2): current key first. Required in production. */
    ASSERTION_JWKS: z.string().min(1).optional(),
    /** Key-encryption key (base64 of 32 bytes), same as apps/auth: opens static upstream headers. */
    AG_KEK_V1: z.string().min(1).optional(),
    SUPABASE_URL: z.url().optional(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
    // Local development only: lets projects point at http://localhost APIs.
    ALLOW_PRIVATE_UPSTREAMS: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    UPSTREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
    /** Default call limits per instance (PR-17): per consent and per project, per minute. */
    RATE_LIMIT_CONSENT_PER_MIN: z.coerce.number().int().positive().default(60),
    RATE_LIMIT_PROJECT_PER_MIN: z.coerce.number().int().positive().default(600),
    UPSTREAM_MAX_RESPONSE_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(1_000_000),
  })
  // B-20: the private-network escape hatch must never be on in production.
  .refine((c) => !(c.NODE_ENV === "production" && c.ALLOW_PRIVATE_UPSTREAMS), {
    message:
      "ALLOW_PRIVATE_UPSTREAMS=true is not allowed when NODE_ENV=production.",
    path: ["ALLOW_PRIVATE_UPSTREAMS"],
  })
  .refine((c) => c.NODE_ENV !== "production" || (c.GATEWAY_PUBLIC_URL.startsWith("https://") && c.AUTH_ISSUER.startsWith("https://")), {
    message: "GATEWAY_PUBLIC_URL and AUTH_ISSUER must be https in production.",
    path: ["AUTH_ISSUER"],
  })
  .refine((c) => c.NODE_ENV !== "production" || !!c.ASSERTION_JWKS, {
    message: "ASSERTION_JWKS is required in production.",
    path: ["ASSERTION_JWKS"],
  })
  .refine((c) => c.NODE_ENV !== "production" || (!!c.SUPABASE_URL && !!c.SUPABASE_SERVICE_ROLE_KEY), {
    message: "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in production (no in-memory demo store).",
    path: ["SUPABASE_URL"],
  })
  .refine((c) => c.NODE_ENV !== "production" || !!c.AG_KEK_V1, {
    message: "AG_KEK_V1 is required in production (static upstream headers are encrypted with it).",
    path: ["AG_KEK_V1"],
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
