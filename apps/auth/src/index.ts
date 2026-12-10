import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { envelopeFromEnv } from "./crypto/envelope.ts";
import { createStore } from "./store.ts";

const config = loadConfig();
const envelope = envelopeFromEnv(process.env, config.NODE_ENV !== "production");
const { app } = createApp(config, createStore(config), envelope);

app.listen(config.PORT, config.HOST, (error?: Error) => {
  if (error) {
    console.error("[auth] failed to start", error);
    process.exit(1);
  }
  console.log(`[auth] listening on http://${config.HOST}:${config.PORT} (issuer ${config.AUTH_ISSUER})`);
});
