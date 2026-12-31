import type { RouteHandler } from "@hono/zod-openapi";
import type { Context } from "hono";

import { fail, ok, withDevice } from "@core/helpers/index.helper";
import type {
  GetConnectionRoute,
  LogoutRoute,
  ReconnectRoute,
  RequestPairingCodeRoute,
} from "@routes/v1/status/status.routes";
import {
  ConnectionError,
  getConnection,
  logout,
  reconnect,
  requestPairingCode,
} from "@services/whatsapp/authentication/connection.service";

async function guard<C extends Context>(c: C, run: () => Promise<Response>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConnectionError) return fail(c, error.message, error.status, error.code);

    return fail(c, error instanceof Error ? error.message : "Unknown error", 500, "INTERNAL_ERROR");
  }
}

export const show: RouteHandler<GetConnectionRoute> = withDevice((c, device) =>
  guard(c, async () => ok(c, await getConnection(device))),
) as never;

export const pairingCode: RouteHandler<RequestPairingCodeRoute> = withDevice((c, device) =>
  guard(c, async () => ok(c, await requestPairingCode(device, (c.req.valid as (t: "json") => { phone: string })("json").phone), "Pairing code issued")),
) as never;

export const logoutDevice: RouteHandler<LogoutRoute> = withDevice((c, device) =>
  guard(c, async () => ok(c, await logout(device), "Logged out")),
) as never;

export const reconnectSocket: RouteHandler<ReconnectRoute> = withDevice((c, device) =>
  guard(c, async () => ok(c, await reconnect(device), "Reconnecting")),
) as never;
