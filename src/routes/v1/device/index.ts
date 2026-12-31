import { createRouter } from "@core/app.core";
import * as deviceController from "@controllers/v1/device.controller";
import { DeviceRoutes } from "./device.routes";

const routes = new DeviceRoutes();

const router = createRouter()
  .openapi(routes.sync, deviceController.sync)
  .openapi(routes.remove, deviceController.remove);

export default router;
