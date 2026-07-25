import { createApp } from "./app.js";
import { settings } from "./config.js";
import { getLogger } from "./logger.js";

const logger = getLogger("server");
const app = createApp();

app.listen(settings.PORT, () => {
  logger.info("server_started", { port: settings.PORT });
});
