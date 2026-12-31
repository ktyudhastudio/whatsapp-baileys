import QRCode from "qrcode";

import type { Device } from "@core/device/device.core";

export class ConnectionError extends Error {
  constructor(
    message: string,
    readonly status: 409 | 503,
    readonly code: string,
  ) {
    super(message);
  }
}

export async function getConnection({ connection }: Device) {
  const snap = connection.snapshot();
  const qrImage = snap.qr ? await QRCode.toDataURL(snap.qr, { margin: 2, width: 320 }) : null;

  return {
    ...snap,
    connected: snap.state === "open",
    qrImage,
  };
}

export async function requestPairingCode(device: Device, phone: string) {
  if (device.connection.snapshot().state === "open") {
    throw new ConnectionError("WhatsApp is already connected; log out first", 409, "ALREADY_CONNECTED");
  }
  if (!device.connection.isWaitingForScan()) {
    throw new ConnectionError("WhatsApp socket is not ready for pairing yet, try again shortly", 503, "SOCKET_NOT_READY");
  }

  await device.requestPairingCode(phone);
  const { pairingCode, pairingCodeExpiresAt } = device.connection.snapshot();

  return { pairingCode: pairingCode!, expiresAt: pairingCodeExpiresAt! };
}

async function waitForQr({ connection }: Device, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline && !connection.snapshot().qr && connection.snapshot().state !== "open") await Bun.sleep(250);
}

export async function reconnect(device: Device) {
  await device.reconnect();
  await waitForQr(device);

  return getConnection(device);
}

export async function logout(device: Device) {
  await device.logout();

  return reconnect(device);
}
