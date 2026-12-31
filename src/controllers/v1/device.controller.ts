import type { RouteHandler } from "@hono/zod-openapi";

import { deviceManager } from "@core/device/device-manager.core";
import { fail, ok } from "@core/helpers/index.helper";
import type { RemoveDeviceRoute, SyncDevicesRoute } from "@routes/v1/device/device.routes";

/** Answers at once: core-hub calls this while it is handling a request of its own. */
export const sync: RouteHandler<SyncDevicesRoute> = (c) => {
  void deviceManager.sync().catch(() => {});

  return ok(c, null, "Syncing devices");
};

export const remove: RouteHandler<RemoveDeviceRoute> = async (c) => {
  try {
    await deviceManager.remove(c.req.valid("param").deviceId);

    return ok(c, null, "Device removed");
  } catch (error) {
    return fail(c, error instanceof Error ? error.message : "Unknown error", 500, "INTERNAL_ERROR");
  }
};
