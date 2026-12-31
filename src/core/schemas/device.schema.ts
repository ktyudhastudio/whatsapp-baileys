import { z } from "@hono/zod-openapi";

export const deviceParamsSchema = z.object({
  deviceId: z.uuid().openapi({ description: "Device id, as given by core-hub", example: "019b7e0c-2f4e-7c1a-9a55-0d8f3a6b1c22" }),
});
