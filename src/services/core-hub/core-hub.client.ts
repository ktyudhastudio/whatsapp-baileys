/** core-hub refused the call (4xx) or stayed unreachable through every retry (status undefined or 5xx). */
export class CoreHubError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }

  /** Another process holds the device's lease. */
  get leaseLost() {
    return this.status === 409;
  }

  /** The device was deleted. */
  get deviceGone() {
    return this.status === 404;
  }
}

export type DeviceInfo = { id: string; name: string };
export type DeviceStatus = "connecting" | "open" | "close" | "logged_out";
export type KeyChanges = { set: Record<string, Record<string, string>>; delete: Record<string, string[]> };

export type CoreHubOptions = {
  url: string;
  token: string;
  /** Names this process; core-hub lets only the lease owner of a device read and write its login. */
  owner: string;
  timeoutMs: number;
  maxRetries: number;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<unknown>;
};

const MAX_DELAY_MS = 8_000;

/**
 * The internal API of core-hub, where every device's login is kept: this service has no database or session files.
 * An unreachable core-hub always throws. It must never look like "no login stored", or a linked number would be
 * replaced by a fresh, unlinked one.
 */
export class CoreHubClient {
  private seq = 0;
  private readonly fetchFn: NonNullable<CoreHubOptions["fetch"]>;
  private readonly sleep: NonNullable<CoreHubOptions["sleep"]>;

  constructor(private readonly opts: CoreHubOptions) {
    this.fetchFn = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  listDevices() {
    return this.request<DeviceInfo[]>("GET", "/devices", { retries: 0 });
  }

  acquireLease(id: string) {
    return this.request("PUT", `/devices/${id}/lease`, { retries: 0 });
  }

  releaseLease(id: string) {
    return this.request("DELETE", `/devices/${id}/lease`, { retries: 1 });
  }

  async readCreds(id: string) {
    const { creds } = await this.request<{ creds: string | null }>("GET", `/devices/${id}/creds`);

    if (creds === undefined) throw new CoreHubError("core-hub answered without creds");

    return creds;
  }

  writeCreds(id: string, creds: string) {
    return this.write("PUT", `/devices/${id}/creds`, { creds });
  }

  readKeys(id: string, type: string, ids: string[]) {
    return this.request<Record<string, string>>("POST", `/devices/${id}/keys/lookup`, { body: { type, ids } });
  }

  writeKeys(id: string, changes: KeyChanges) {
    return this.write("PUT", `/devices/${id}/keys`, changes);
  }

  clearLogin(id: string) {
    return this.write("DELETE", `/devices/${id}/login`);
  }

  reportStatus(id: string, status: DeviceStatus, jid?: string) {
    return this.write("PUT", `/devices/${id}/status`, { status, jid: jid ?? null });
  }

  /** Numbered so core-hub can drop a write that arrives late, after a newer one. Retries keep the number. */
  private write(method: string, path: string, body?: unknown) {
    return this.request(method, path, { body, seq: ++this.seq });
  }

  private async request<T = unknown>(
    method: string,
    path: string,
    { body, seq, retries = this.opts.maxRetries }: { body?: unknown; seq?: number; retries?: number } = {},
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send<T>(method, path, body, seq);
      } catch (error) {
        const status = error instanceof CoreHubError ? error.status : undefined;
        const retryable = status === undefined || status === 408 || status === 429 || status >= 500;

        if (!retryable || attempt >= retries) throw error;
        await this.sleep(Math.min(MAX_DELAY_MS, 500 * 2 ** attempt));
      }
    }
  }

  private async send<T>(method: string, path: string, body: unknown, seq: number | undefined): Promise<T> {
    const what = `${method} ${path}`;
    let response: Response;
    let payload: { data?: T; message?: string } | undefined;

    try {
      response = await this.fetchFn(`${this.opts.url}/api/internal/whatsapp${path}`, {
        method,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.opts.token}`,
          "X-Lease-Owner": this.opts.owner,
          ...(seq !== undefined && { "X-Write-Seq": String(seq) }),
          ...(body !== undefined && { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
      payload = await response.json().catch(() => undefined) as typeof payload;
    } catch (error) {
      throw new CoreHubError(`core-hub unreachable (${what}): ${error instanceof Error ? error.message : error}`);
    }

    if (!response.ok) throw new CoreHubError(`core-hub answered ${response.status} (${what}): ${payload?.message ?? "no message"}`, response.status);
    if (!payload) throw new CoreHubError(`core-hub answered without JSON (${what})`);

    return payload.data as T;
  }
}
