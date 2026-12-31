import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  isJidBroadcast,
  makeCacheableSignalKeyStore,
  type WASocket,
  type WAVersion,
} from "@whiskeysockets/baileys";
import type { Boom } from "@hapi/boom";

import env from "@/config/env.config";
import { ConnectionState } from "@core/connection-state.core";
import { coreHub } from "@services/core-hub/index";
import { CoreHubError, type DeviceInfo } from "@services/core-hub/core-hub.client";
import { log, logger } from "@core/helpers/logger.helper";
import { DeviceCache } from "@core/whatsapp-cache.core";
import whatsappEvents from "@core/whatsapp-events.core";
import { RemoteAuthState } from "./remote-auth-state.core";

const LEASE_RENEW_MS = 20_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_BAD_SESSION_RETRIES = 3;
const VERSION_TTL_MS = 60 * 60 * 1000;

let version: { value: WAVersion; at: number } | undefined;

async function getVersion() {
  if (version && Date.now() - version.at < VERSION_TTL_MS) return version.value;

  const latest = await fetchLatestBaileysVersion();
  if (latest.error) log.warn("WhatsApp: failed to fetch latest version, using bundled version", { err: latest.error });
  else version = { value: latest.version, at: Date.now() };

  return latest.version;
}

/** One WhatsApp number: its socket, connection state and caches. Its login lives in core-hub, see RemoteAuthState. */
export class Device {
  readonly id: string;
  readonly name: string;
  readonly connection = new ConnectionState();
  readonly cache = new DeviceCache();

  private sock?: WASocket;
  private store?: RemoteAuthState;
  private renewal?: ReturnType<typeof setInterval>;
  private stopped = false;
  /** Grows with every connect; anything that belongs to an older one is ignored. */
  private epoch = 0;
  private attempts = 0;
  private badSessions = 0;

  constructor(
    info: DeviceInfo,
    /** The device stopped by itself: its lease was lost or it was deleted. */
    private readonly onStopped: (device: Device) => void,
  ) {
    this.id = info.id;
    this.name = info.name;
  }

  /** Throws when another process holds the device or core-hub is down. */
  async start() {
    await coreHub.acquireLease(this.id);

    if (this.stopped) {
      await coreHub.releaseLease(this.id);
      return;
    }

    this.renewal = setInterval(() => void this.renewLease(), LEASE_RENEW_MS);
    void this.connect();
  }

  /** Closes the socket, saves what is pending and lets another process take over. The number stays linked. */
  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.renewal);
    await this.disconnect();

    try {
      await coreHub.releaseLease(this.id);
    } catch (err) {
      log.warn("WhatsApp: failed to release the device, its lease runs out by itself", { device: this.name, err });
    }
  }

  /** The socket to act with; throws while the number is not connected. */
  get socket(): WASocket {
    if (!this.sock || this.connection.snapshot().state !== "open") throw new Error("WhatsApp socket is not connected yet");

    return this.sock;
  }

  async requestPairingCode(phone: string) {
    if (!this.sock) throw new Error("WhatsApp socket is not connected yet");

    this.connection.setPairingCode(await this.sock.requestPairingCode(phone));
  }

  async reconnect() {
    this.attempts = 0;
    await this.connect();
  }

  /** Unlinks the number from WhatsApp and forgets its login. */
  async logout() {
    const sock = this.sock;

    if (sock) {
      // Detach first so the automatic loggedOut handling does not race this flow.
      sock.ev.removeAllListeners("connection.update");

      try {
        await sock.logout();
      } catch (err) {
        // The device may stay listed on the phone; its login is still dropped.
        log.warn("WhatsApp: logout request failed, clearing the login anyway", { device: this.name, err });
      }
    }

    await this.clearLogin();
    this.connection.setMe(null);
  }

  private async clearLogin() {
    this.cache.clear();

    // A store of its own: the connection's may be closed already.
    await this.disconnect();
    await new RemoteAuthState(coreHub, this.id, (error) => this.handleStoreFailure(error, this.epoch)).clear();
  }

  private async renewLease() {
    try {
      await coreHub.acquireLease(this.id);
    } catch (error) {
      if (error instanceof CoreHubError && (error.leaseLost || error.deviceGone)) return this.abandon(error);

      // Nobody else can take the lease while core-hub is down, so the number stays connected.
      log.warn("WhatsApp: failed to renew the device lease", { device: this.name, err: error });
    }
  }

  private async abandon(error: CoreHubError) {
    if (this.stopped) return;
    log.error("WhatsApp: device lost, stopping it", { device: this.name, err: error });

    this.stopped = true;
    clearInterval(this.renewal);
    this.onStopped(this);
    await this.disconnect();
  }

  private async disconnect() {
    this.epoch++;
    const { sock, store } = this;
    this.sock = undefined;
    this.store = undefined;

    if (sock) {
      try {
        for (const event of ["connection.update", "messages.upsert", "groups.update", "group-participants.update", "presence.update", "call", "messages.update"] as const) {
          sock.ev.removeAllListeners(event);
        }
        sock.end(undefined);
      } catch (err) {
        log.debug("WhatsApp: error while closing old socket", { device: this.name, err });
      }
    }
    if (this.connection.snapshot().state !== "close") this.connection.update({ connection: "close" });

    await store?.close();
  }

  private async connect() {
    if (this.stopped) return;
    // Never two sockets on one login (WhatsApp answers 440 connectionReplaced), and the old one's writes land first.
    const closing = this.disconnect();
    const epoch = this.epoch;
    await closing;
    if (this.stopped || epoch !== this.epoch) return;

    this.connection.reset();

    const store = new RemoteAuthState(coreHub, this.id, (error) => this.handleStoreFailure(error, epoch));
    this.store = store;

    try {
      const { state, saveCreds } = await store.load();
      const waVersion = await getVersion();
      if (this.stopped || epoch !== this.epoch) return;

      const sock = makeWASocket({
        version: waVersion,
        logger: logger.child({ device: this.name }),
        auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
        browser: Browsers[env.WA_BROWSER_PLATFORM](env.APP_NAME),
        markOnlineOnConnect: env.WA_MARK_ONLINE_ON_CONNECT,
        syncFullHistory: env.WA_SYNC_FULL_HISTORY,
        msgRetryCounterCache: this.cache.retryCounters,
        maxMsgRetryCount: env.WA_MAX_MSG_RETRY_COUNT,
        connectTimeoutMs: env.WA_CONNECT_TIMEOUT_MS,
        defaultQueryTimeoutMs: env.WA_QUERY_TIMEOUT_MS,
        keepAliveIntervalMs: env.WA_KEEP_ALIVE_INTERVAL_MS,
        // The core-hub client already retries.
        transactionOpts: { maxCommitRetries: 1, delayBetweenTriesMs: 0 },
        shouldIgnoreJid: (jid) => env.WA_IGNORE_BROADCAST && Boolean(isJidBroadcast(jid)),
        getMessage: this.cache.getMessage,
        cachedGroupMetadata: this.cache.getGroupMetadata,
      });
      this.sock = sock;

      // Failures reach handleStoreFailure; the catches only keep them from being unhandled as well.
      sock.ev.on("creds.update", () => void saveCreds().catch(() => {}));
      sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
        if (epoch !== this.epoch) return;
        this.connection.update({ connection, lastDisconnect, qr });

        if (connection === "open") {
          this.attempts = 0;
          this.badSessions = 0;
          if (sock.user) this.connection.setMe({ jid: sock.user.id, name: sock.user.name });
          log.info("WhatsApp: connection opened", { device: this.name, id: sock.user?.id });
        }
        if (connection) void store.reportStatus(connection, sock.user?.id).catch(() => {});
        if (connection === "close") void this.handleDisconnect(lastDisconnect?.error, epoch);
      });

      whatsappEvents(this, sock);
    } catch (error) {
      if (epoch !== this.epoch) return;
      log.error("WhatsApp: failed to initialize socket", { device: this.name, err: error });
      // A store failure has already scheduled its own reconnect.
      if (!(error instanceof CoreHubError)) this.reconnectIn(this.backoff(), epoch);
    }
  }

  private handleStoreFailure(error: unknown, epoch: number) {
    if (this.stopped || epoch !== this.epoch) return;
    if (error instanceof CoreHubError && (error.leaseLost || error.deviceGone)) return void this.abandon(error);

    const delay = this.backoff();
    log.error(`WhatsApp: login cannot be read or saved in core-hub, reconnecting in ${delay}ms`, { device: this.name, err: error });
    void this.disconnect();
    this.reconnectIn(delay, this.epoch);
  }

  private backoff() {
    return Math.min(env.WA_RECONNECT_DELAY_MS * 2 ** Math.min(this.attempts++, 6), MAX_BACKOFF_MS);
  }

  private reconnectIn(delayMs: number, epoch: number) {
    setTimeout(() => {
      if (!this.stopped && epoch === this.epoch) void this.connect();
    }, delayMs);
  }

  /** Clears the login, then links anew. A failed clear has scheduled its own reconnect. */
  private async relink(delayMs: number) {
    try {
      await this.clearLogin();
    } catch {
      return;
    }
    this.reconnectIn(delayMs, this.epoch);
  }

  private async handleDisconnect(error: Error | undefined, epoch: number) {
    const statusCode = (error as Boom | undefined)?.output?.statusCode;
    const meta = { device: this.name, statusCode, reason: statusCode ? DisconnectReason[statusCode] : undefined, err: error };

    // Pairing code/QR was never completed. Baileys has already stored half-paired creds (`me` set, not registered);
    // reconnecting with them makes WhatsApp answer 401, which looks like a logout. Discard them and pair afresh.
    if (statusCode === DisconnectReason.timedOut && /QR refs attempts ended/i.test(error?.message ?? "")) {
      const delay = this.backoff();
      log.warn(`WhatsApp: pairing not completed in time, new pairing in ${delay}ms`, meta);
      return this.relink(delay);
    }

    switch (statusCode) {
      case DisconnectReason.loggedOut:
        log.warn("WhatsApp: logged out, clearing the login and requesting a new one", meta);
        return this.relink(env.WA_RECONNECT_DELAY_MS);

      case DisconnectReason.badSession:
        // Often transient: retry before giving up on the login.
        if (++this.badSessions > MAX_BAD_SESSION_RETRIES) {
          this.badSessions = 0;
          log.warn("WhatsApp: session still bad after retries, clearing the login", meta);
          return this.relink(env.WA_RECONNECT_DELAY_MS);
        }
        log.warn(`WhatsApp: bad session (${this.badSessions}/${MAX_BAD_SESSION_RETRIES}), retrying`, meta);
        return this.reconnectIn(this.backoff(), epoch);

      case DisconnectReason.restartRequired:
        log.info("WhatsApp: restart required, reconnecting", meta);
        return this.reconnectIn(0, epoch);

      case DisconnectReason.connectionReplaced:
        // Something else uses this login. Retry slowly instead of dying forever.
        log.error("WhatsApp: connection replaced (another instance uses this login), retrying in 60s", meta);
        return this.reconnectIn(MAX_BACKOFF_MS, epoch);

      case DisconnectReason.multideviceMismatch:
      case DisconnectReason.forbidden:
        log.error("WhatsApp: connection closed permanently, not reconnecting", meta);
        return;

      default: {
        const delay = this.backoff();
        log.warn(`WhatsApp: connection closed, reconnecting in ${delay}ms`, meta);
        return this.reconnectIn(delay, epoch);
      }
    }
  }
}
