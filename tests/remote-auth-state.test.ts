import { describe, expect, test } from "bun:test";
import { initAuthCreds, proto } from "@whiskeysockets/baileys";

import { CoreHubClient, CoreHubError } from "../src/services/core-hub/core-hub.client";
import { RemoteAuthState } from "../src/core/device/remote-auth-state.core";

type Call = { method: string; path: string; seq: number | null; body: any };

/** Stands in for core-hub: keeps creds and keys as text, like the real one. */
function fakeHub(maxRetries = 2) {
  const hub = {
    calls: [] as Call[],
    creds: null as string | null,
    keys: new Map<string, string>(),
    /** Statuses to answer first; 0 is a network failure. */
    failures: [] as number[],
    client: undefined as unknown as CoreHubClient,
  };

  hub.client = new CoreHubClient({
    url: "http://hub",
    token: "secret",
    owner: "bot-a",
    timeoutMs: 1000,
    maxRetries,
    sleep: async () => {},
    fetch: async (url, init) => {
      const headers = new Headers(init.headers);
      const call: Call = {
        method: init.method!,
        path: new URL(url).pathname.replace("/api/internal/whatsapp/devices/d1", ""),
        seq: headers.has("X-Write-Seq") ? Number(headers.get("X-Write-Seq")) : null,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      };
      expect(headers.get("Authorization")).toBe("Bearer secret");
      expect(headers.get("X-Lease-Owner")).toBe("bot-a");
      hub.calls.push(call);

      const failure = hub.failures.shift();
      if (failure === 0) throw new TypeError("connection refused");
      if (failure) return Response.json({ message: "no" }, { status: failure });

      let data: unknown = null;
      if (call.path === "/creds" && call.method === "GET") data = { creds: hub.creds };
      if (call.path === "/creds" && call.method === "PUT") hub.creds = call.body.creds;
      if (call.path === "/keys/lookup") {
        data = Object.fromEntries(call.body.ids.flatMap((id: string) => {
          const value = hub.keys.get(`${call.body.type}|${id}`);
          return value === undefined ? [] : [[id, value]];
        }));
      }
      if (call.path === "/keys") {
        for (const [type, values] of Object.entries<Record<string, string>>(call.body.set)) for (const [id, value] of Object.entries(values)) hub.keys.set(`${type}|${id}`, value);
        for (const [type, ids] of Object.entries<string[]>(call.body.delete)) for (const id of ids) hub.keys.delete(`${type}|${id}`);
      }
      return Response.json({ status: "success", data });
    },
  });

  return hub;
}

function open(hub: ReturnType<typeof fakeHub>) {
  const failures: unknown[] = [];
  return { store: new RemoteAuthState(hub.client, "d1", (error) => failures.push(error)), failures };
}

describe("RemoteAuthState", () => {
  test("creds survive a restart with their binary keys intact", async () => {
    const hub = fakeHub();
    const first = await open(hub).store.load();
    first.state.creds.me = { id: "628@s.whatsapp.net" };
    await first.saveCreds();

    const second = await open(hub).store.load();
    expect(second.state.creds.me?.id).toBe("628@s.whatsapp.net");
    expect(Buffer.from(second.state.creds.noiseKey.private).equals(Buffer.from(first.state.creds.noiseKey.private))).toBe(true);
    expect(second.state.creds.registrationId).toBe(first.state.creds.registrationId);
  });

  test("keys are stored, read back in their own type, and deleted", async () => {
    const hub = fakeHub();
    const { keys } = (await open(hub).store.load()).state;
    const pair = initAuthCreds().noiseKey;

    await keys.set({
      "pre-key": { "1": pair, "2": pair },
      session: { "628:3.0": Buffer.from([1, 2, 255]) },
      "app-state-sync-key": { "a/b=": proto.Message.AppStateSyncKeyData.fromObject({ keyData: Buffer.from([9]) }) },
    });
    await keys.set({ "pre-key": { "1": null } });

    expect(Object.keys(await keys.get("pre-key", ["1", "2"]))).toEqual(["2"]);
    expect([...(await keys.get("session", ["628:3.0"]))["628:3.0"]!]).toEqual([1, 2, 255]);
    const sync = (await keys.get("app-state-sync-key", ["a/b="]))["a/b="]!;
    expect([...(sync.keyData as Uint8Array)]).toEqual([9]);
  });

  test("an unreachable core-hub is an error, never a fresh login", async () => {
    const hub = fakeHub();
    hub.failures = [0, 503, 500];
    const { store, failures } = open(hub);

    expect(store.load()).rejects.toBeInstanceOf(CoreHubError);
    await Bun.sleep(1);
    expect(failures).toHaveLength(1);
    expect(hub.calls).toHaveLength(3);
  });

  test("a retry keeps its number and later writes get higher ones, in order", async () => {
    const hub = fakeHub();
    const { state, saveCreds } = await open(hub).store.load();
    hub.failures = [0, 502];

    await Promise.all([state.keys.set({ session: { a: Buffer.from("1") } }), saveCreds(), state.keys.set({ session: { a: Buffer.from("2") } })]);

    expect(hub.calls.slice(1).map(({ path, seq }) => [path, seq])).toEqual([["/keys", 1], ["/keys", 1], ["/keys", 1], ["/creds", 2], ["/keys", 3]]);
  });

  test("losing the lease closes the store at once and is reported once", async () => {
    const hub = fakeHub();
    const { store, failures } = open(hub);
    const { state, saveCreds } = await store.load();
    hub.failures = [409];

    const results = await Promise.allSettled([saveCreds(), state.keys.set({ session: { a: null } }), saveCreds()]);

    expect(results.every(({ status }) => status === "rejected")).toBe(true);
    expect(hub.calls).toHaveLength(2);
    expect(failures).toHaveLength(1);
    expect((failures[0] as CoreHubError).leaseLost).toBe(true);
    expect(saveCreds()).rejects.toThrow("closed");
  });

  test("closing lets queued writes finish and refuses new ones", async () => {
    const hub = fakeHub();
    const { store, failures } = open(hub);
    const { saveCreds } = await store.load();
    const pending = saveCreds();

    await store.close();
    await pending;

    expect(hub.creds).not.toBeNull();
    expect(saveCreds()).rejects.toThrow("closed");
    expect(failures).toHaveLength(0);
  });
});
