import { coreHub } from "@services/core-hub/index";
import { CoreHubError } from "@services/core-hub/core-hub.client";
import { log } from "@core/helpers/logger.helper";
import { Device } from "./device.core";

const SYNC_INTERVAL_MS = 30_000;
/** Between two starts, so many numbers do not all connect at the same moment. */
const START_GAP_MS = 500;

/** Runs the devices core-hub says are enabled. core-hub owns the list; this only follows it. */
export class DeviceManager {
  private readonly devices = new Map<string, Device>();
  private timer?: ReturnType<typeof setInterval>;
  private syncing: Promise<void> = Promise.resolve();
  private stopped = false;

  start() {
    this.timer = setInterval(() => void this.sync().catch(() => {}), SYNC_INTERVAL_MS);
    void this.sync().catch(() => {});
  }

  get(id: string) {
    return this.devices.get(id);
  }

  /** Starts devices that were added or enabled, stops those disabled or deleted. Runs one at a time. */
  sync() {
    const run = this.syncing.then(() => this.reconcile());
    this.syncing = run.catch(() => {});

    return run;
  }

  /** Unlinks the number and stops it; core-hub deletes the device next. A device that is not running is left alone. */
  async remove(id: string) {
    const device = this.devices.get(id);
    if (!device) return;

    await device.logout();
    this.devices.delete(id);
    await device.stop();
  }

  async stopAll() {
    this.stopped = true;
    clearInterval(this.timer);
    await Promise.all([...this.devices.values()].map((device) => device.stop()));
    this.devices.clear();
  }

  private async reconcile() {
    if (this.stopped) return;

    let wanted;
    try {
      wanted = await coreHub.listDevices();
    } catch (error) {
      log.warn("WhatsApp: failed to list devices from core-hub, keeping the running ones", { err: error });
      throw error;
    }

    const ids = new Set(wanted.map(({ id }) => id));
    for (const [id, device] of this.devices) {
      if (ids.has(id)) continue;
      log.info("WhatsApp: stopping device", { device: device.name });
      this.devices.delete(id);
      await device.stop();
    }

    let started = 0;
    for (const info of wanted) {
      if (this.stopped) return;
      if (this.devices.has(info.id)) continue;
      if (started++) await Bun.sleep(START_GAP_MS);
      if (this.stopped) return;

      const device = new Device(info, (gone) => this.devices.delete(gone.id));
      this.devices.set(info.id, device);
      try {
        await device.start();
        log.info("WhatsApp: device started", { device: info.name });
      } catch (error) {
        this.devices.delete(info.id);
        const held = error instanceof CoreHubError && error.leaseLost;
        log.warn(held ? "WhatsApp: device runs in another process, trying again later" : "WhatsApp: failed to start device, trying again later", {
          device: info.name,
          err: error,
        });
      }
    }
  }
}

export const deviceManager = new DeviceManager();
