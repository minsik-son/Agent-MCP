import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createStore } from "./store.ts";

const config = loadConfig();
const { app } = createApp(config, createStore(config));

app.listen(config.PORT, config.HOST, (error?: Error) => {
  if (error) {
    console.error("[auth] failed to start", error);
    process.exit(1);
  }
  console.log(`[auth] listening on http://${config.HOST}:${config.PORT} (issuer ${config.AUTH_ISSUER})`);
});
