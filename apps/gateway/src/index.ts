import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createProjectStore } from "./projects.ts";

const config = loadConfig();
const app = createApp(config, createProjectStore(config));

app.listen(config.PORT, config.HOST, (error?: Error) => {
  if (error) {
    console.error("[gateway] failed to start", error);
    process.exit(1);
  }
  console.log(`[gateway] listening on http://${config.HOST}:${config.PORT}`);
});
