import { createRemoteJWKSet } from "jose";
import { createDemoApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createHandoffSigner } from "./handoff.ts";

const config = loadConfig();
const handoff = await createHandoffSigner({
  slug: config.PROJECT_SLUG,
  audience: config.AUTH_ISSUER,
  secret: config.HANDOFF_SECRET,
  jwks: config.HANDOFF_JWKS,
});
if (!handoff) console.warn("[demo-shop] No handoff key: set DEMO_HANDOFF_SECRET (HS256) or DEMO_HANDOFF_JWKS (ES256).");

const app = createDemoApp(config, {
  gatewayJwks: createRemoteJWKSet(new URL(config.GATEWAY_JWKS_URL), { cacheMaxAge: 10 * 60_000, cooldownDuration: 30_000 }),
  handoff,
});
app.listen(config.PORT, config.HOST, () => {
  console.log(`[demo-shop] ${config.PUBLIC_URL} (listening on ${config.HOST}:${config.PORT}); spec at ${config.PUBLIC_URL}/openapi.json`);
});
