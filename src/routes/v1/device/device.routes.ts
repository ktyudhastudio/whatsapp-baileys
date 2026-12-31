import { createRoute } from "@hono/zod-openapi";

import { nullSuccessResponse } from "@core/schemas/common.schema";
import { deviceParamsSchema } from "@core/schemas/device.schema";
import { BaseRoutes } from "@routes/base.route";

export class DeviceRoutes extends BaseRoutes {
  sync = createRoute({
    tags: ["Device"],
    description: "Start and stop devices now to match the list in core-hub (this also happens every 30 seconds)",
    path: "/devices/sync",
    method: "post",
    responses: {
      200: this.successResponse(nullSuccessResponse, "Devices are being synced"),
    },
  });

  remove = createRoute({
    tags: ["Device"],
    description: "Unlink the device from WhatsApp, clear its login and stop it",
    path: "/devices/{deviceId}",
    method: "delete",
    request: { params: deviceParamsSchema },
    responses: {
      200: this.successResponse(nullSuccessResponse, "Device removed"),
      500: this.errorResponse("Internal error"),
    },
  });
}

export type SyncDevicesRoute = typeof DeviceRoutes.prototype.sync;
export type RemoveDeviceRoute = typeof DeviceRoutes.prototype.remove;
