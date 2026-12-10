import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createStore } from "./store.ts";

const config = loadConfig();
const app = createApp(config, createStore(config));

app.listen(config.PORT, config.HOST, (error?: Error) => {
  if (error) {
    console.error("[gateway] failed to start", error);
    process.exit(1);
  }
  console.log(`[gateway] listening on http://${config.HOST}:${config.PORT}`);
});
