import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
} from "@whiskeysockets/baileys";

import type { CoreHubClient, DeviceStatus, KeyChanges } from "@services/core-hub/core-hub.client";

const encode = (value: unknown) => JSON.stringify(value, BufferJSON.replacer);
const decode = (value: string) => JSON.parse(value, BufferJSON.reviver);

/**
 * One connection's view of a device's login in core-hub. Writes run one after another, so an older state never lands
 * on a newer one. The first failure closes the store and is reported once: a socket whose login can no longer be saved
 * must not go on, because the keys it uses would be lost at the next restart.
 */
export class RemoteAuthState {
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private failed = false;

  constructor(
    private readonly hub: CoreHubClient,
    private readonly deviceId: string,
    private readonly onFailure: (error: unknown) => void,
  ) {}

  async load(): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
    const stored = await this.guard(() => this.hub.readCreds(this.deviceId));
    const creds: AuthenticationCreds = stored === null ? initAuthCreds() : decode(stored);

    return {
      state: {
        creds,
        keys: {
          get: (type, ids) => this.guard(() => this.readKeys(type, ids)),
          set: (data) => this.write(() => this.hub.writeKeys(this.deviceId, toChanges(data))),
        },
      },
      // Encoded when its turn comes, so it always saves the newest creds.
      saveCreds: () => this.write(() => this.hub.writeCreds(this.deviceId, encode(creds))),
    };
  }

  clear() {
    return this.write(() => this.hub.clearLogin(this.deviceId));
  }

  reportStatus(status: DeviceStatus, jid?: string) {
    return this.write(() => this.hub.reportStatus(this.deviceId, status, jid));
  }

  /** Refuses further writes; those already queued still go out. Resolves when they have. */
  async close() {
    this.closed = true;
    await this.tail;
  }

  private async readKeys<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
    const values = ids.length ? await this.hub.readKeys(this.deviceId, type, ids) : {};
    const data: { [id: string]: SignalDataTypeMap[T] } = {};

    for (const [id, value] of Object.entries(values)) {
      const decoded = decode(value);

      data[id] = type === "app-state-sync-key" ? proto.Message.AppStateSyncKeyData.fromObject(decoded) : decoded;
    }

    return data;
  }

  private async write(run: () => Promise<unknown>) {
    if (this.closed) throw new Error("WhatsApp login store is closed");

    const turn = this.tail.then(() => this.guard(run, true));
    this.tail = turn.catch(() => {});
    await turn;
  }

  private async guard<T>(run: () => Promise<T>, isWrite = false): Promise<T> {
    if (this.failed || (this.closed && !isWrite)) throw new Error("WhatsApp login store is closed");

    try {
      return await run();
    } catch (error) {
      if (!this.failed) {
        this.failed = true;
        this.closed = true;
        this.onFailure(error);
      }
      throw error;
    }
  }
}

export function toChanges(data: SignalDataSet): KeyChanges {
  const changes: KeyChanges = { set: {}, delete: {} };

  for (const [type, values] of Object.entries(data)) {
    for (const [id, value] of Object.entries(values ?? {})) {
      if (value === null || value === undefined) (changes.delete[type] ??= []).push(id);
      else (changes.set[type] ??= {})[id] = encode(value);
    }
  }

  return changes;
}
