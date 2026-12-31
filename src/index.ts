import env from "@/config/env.config";
import coreRoutes from "@/core/routes.core";
import createApp, { createRouter } from "@/core/app.core";

// WHATSAPP
import { deviceManager, type DeviceManager } from "@core/device/device-manager.core";
import { log } from "@core/helpers/index.helper";

// `bun --hot` runs this file again in the same process: hand the devices over instead of running them twice.
const running = globalThis as typeof globalThis & { deviceManager?: DeviceManager };
await running.deviceManager?.stopAll();
running.deviceManager = deviceManager;

const app = createRouter();

coreRoutes(app);

app.doc("/openapi.json", {
  openapi: "3.0.0",
  info: { title: env.APP_NAME, version: "1.0.0" },
});

createApp(app);
deviceManager.start();

async function shutdown(signal: string) {
  log.info(`Server: ${signal} received, stopping devices`);
  // Releases the leases, so the next process can take the devices over at once.
  await Promise.race([running.deviceManager?.stopAll(), Bun.sleep(8_000)]);
  process.exit(0);
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.removeAllListeners(signal);
  process.once(signal, () => void shutdown(signal));
}
