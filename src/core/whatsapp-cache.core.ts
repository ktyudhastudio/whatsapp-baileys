import NodeCache from "@cacheable/node-cache";
import type {
  BaileysEventMap,
  CacheStore,
  GroupMetadata,
  proto,
  WAMessageKey,
  WASocket,
} from "@whiskeysockets/baileys";

export type CallState = {
  from: string;
  isVideo: boolean;
  offerAt: Date;
  acceptedAt?: Date;
};

import env from "@/config/env.config";
import { log } from "@core/helpers/index.helper";

const redirectReplyMapCache = new NodeCache<string>({
  stdTTL: env.WA_REDIRECT_MAP_TTL_S,
  useClones: false,
});

const callStateCache = new NodeCache<CallState>({
  stdTTL: 3600,
  useClones: false,
});

const messageCacheKey = (key: WAMessageKey) => `${key.remoteJid}:${key.id}`;

/** What Baileys needs in memory for one device; two numbers in the same group must not share it. */
export class DeviceCache {
  readonly retryCounters = new NodeCache() as CacheStore;

  private readonly messages = new NodeCache<proto.IMessage>({ stdTTL: env.WA_MESSAGE_CACHE_TTL_S, useClones: false });
  private readonly groups = new NodeCache<GroupMetadata>({ stdTTL: env.WA_GROUP_CACHE_TTL_S, useClones: false });

  readonly getMessage = async (key: WAMessageKey) => this.messages.get(messageCacheKey(key));

  readonly getGroupMetadata = async (jid: string) => this.groups.get(jid);

  rememberMessages({ messages }: BaileysEventMap["messages.upsert"]) {
    for (const { key, message } of messages) {
      if (key.id && message) this.messages.set(messageCacheKey(key), message);
    }
  }

  async refreshGroupMetadata(sock: WASocket, jid: string) {
    try {
      this.groups.set(jid, await sock.groupMetadata(jid));

      log.debug("WhatsApp: group metadata cached", { jid });
    } catch (error) {
      log.error("WhatsApp: failed to refresh group metadata", { jid, err: error });
    }
  }

  clear() {
    this.messages.flushAll();
    this.groups.flushAll();
  }
}

export function setRedirectReplyMapping(groupMessageId: string, senderJid: string) {
  redirectReplyMapCache.set(groupMessageId, senderJid);

  log.debug("WhatsApp: redirect reply mapping set", { groupMessageId, senderJid });
}

export function getRedirectReplyMapping(groupMessageId: string) {
  return redirectReplyMapCache.get(groupMessageId);
}

export function setCallState(callId: string, state: CallState) {
  callStateCache.set(callId, state);
}

export function getCallState(callId: string) {
  return callStateCache.get(callId);
}

export function deleteCallState(callId: string) {
  callStateCache.del(callId);
}
