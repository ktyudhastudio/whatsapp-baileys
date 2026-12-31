import { createRouter } from "@core/app.core";

import deviceRoutes from "./device";
import statusRoutes from "./status";
import messageRoutes from "./message";
import mediaRoutes from "./media";
import socialRoutes from "./social";
import chatRoutes from "./chat";
import groupRoutes from "./group";
import broadcastRoutes from "./broadcast";
import privacyRoutes from "./privacy";
import callRoutes from "./call";

// Every feature acts as one device, so its routes live under that device.
const features = createRouter()
  .route("/", statusRoutes)
  .route("/", messageRoutes)
  .route("/", mediaRoutes)
  .route("/", socialRoutes)
  .route("/", chatRoutes)
  .route("/", groupRoutes)
  .route("/", broadcastRoutes)
  .route("/", privacyRoutes)
  .route("/", callRoutes);

const router = createRouter()
  .route("/", deviceRoutes)
  .route("/devices/:deviceId", features);

export default router;
