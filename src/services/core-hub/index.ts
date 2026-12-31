import { randomUUID } from "node:crypto";
import { hostname } from "node:os";

import env from "@/config/env.config";
import { CoreHubClient } from "./core-hub.client";

export const coreHub = new CoreHubClient({
  url: env.CORE_HUB_URL,
  token: env.CORE_HUB_TOKEN,
  owner: `${hostname().slice(0, 40)}-${process.pid}-${randomUUID()}`,
  timeoutMs: env.CORE_HUB_TIMEOUT_MS,
  maxRetries: env.CORE_HUB_MAX_RETRIES,
});
