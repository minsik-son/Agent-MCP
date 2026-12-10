import { createApp } from "./app.ts";
import { createAssertionSigner } from "./assertion.ts";
import { loadConfig } from "./config.ts";
import { createStore } from "./store.ts";

const config = loadConfig();
const signer = await createAssertionSigner(config.GATEWAY_PUBLIC_URL.replace(/\/+$/, ""), config.ASSERTION_JWKS);
const app = createApp(config, createStore(config), { signer });
console.log(`[gateway] verifying access tokens from ${config.AUTH_ISSUER}`);

const server = app.listen(config.PORT, config.HOST, (error?: Error) => {
  if (error) {
    console.error("[gateway] failed to start", error);
    process.exit(1);
  }
  console.log(`[gateway] listening on http://${config.HOST}:${config.PORT}`);
});

// ADR-13: write queued audit rows before the process exits.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    server.close();
    void app.audit.close().finally(() => process.exit(0));
  });
}
