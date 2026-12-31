import type { WASocket } from "@whiskeysockets/baileys";

import type { Device } from "@core/device/device.core";
import { handleQrCode } from "@services/whatsapp/authentication/qrcode.service";
import { handleIncomingMessages } from "@services/whatsapp/message/incoming-message.service";
import { handlePresenceUpdate } from "@services/whatsapp/chat/presence.service";
import { handleIncomingCalls } from "@services/whatsapp/call/call.service";
import { handlePollVoteUpdates } from "@services/whatsapp/message/poll-message.service";

/** What a device does with WhatsApp events. Connecting and saving the login are Device's own, see device.core.ts. */
export default function whatsappEvents({ name, cache }: Device, sock: WASocket) {
  sock.ev.on("connection.update", ({ qr }) => {
    if (qr) handleQrCode(name, qr);
  });

  sock.ev.on("messages.upsert", (event) => {
    cache.rememberMessages(event);
    handleIncomingMessages(sock, event);
  });

  sock.ev.on("groups.update", (updates) => {
    for (const { id } of updates) if (id) cache.refreshGroupMetadata(sock, id);
  });

  sock.ev.on("group-participants.update", ({ id }) => cache.refreshGroupMetadata(sock, id));

  sock.ev.on("presence.update", handlePresenceUpdate);

  sock.ev.on("call", (calls) => handleIncomingCalls(sock, calls));

  sock.ev.on("messages.update", (updates) => handlePollVoteUpdates(sock, updates, cache.getMessage));
}
