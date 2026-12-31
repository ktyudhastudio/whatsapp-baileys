import type { RouteHandler } from "@hono/zod-openapi";

import { ok, withDevice } from "@core/helpers/index.helper";
import type { GetStatusRoute } from "@routes/v1/status/status.routes";

export const getStatus: RouteHandler<GetStatusRoute> = withDevice(async (c, { connection }) =>
  ok(c, { connected: connection.snapshot().state === "open" }),
);
