import qrcode from "qrcode-terminal";

import { log } from "@core/helpers/index.helper";

export function handleQrCode(device: string, qr: string) {
  log.info(`WhatsApp: scan the QR code below to link "${device}"`);

  qrcode.generate(qr, { small: true });
}
