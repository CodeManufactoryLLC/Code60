import { createHash, randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  LAN_DEVICE_LIMITS,
  LAN_DEVICES_FORMAT,
  type LanDevicesFile,
  lanDevicesFileSchema,
  type StoredLanDevice,
  serverDevicesFileSchema,
} from "../bridge/index.js";
import { fileCode, readPrivateJson, writePrivateJson } from "../platform/index.js";
import { sameSecret } from "./sessions.js";

const FILE_NAME = "lan-devices.json";
/** A device's last-used time is saved again only after this long, so new tabs rarely write. */
const SEEN_WRITE_MS = 60_000;

/**
 * A short label from a fixed vocabulary, such as "Safari on iPhone". The user agent itself is
 * never stored, so page-controlled text never reaches the localhost settings page.
 */
export function lanDeviceLabel(userAgent: string | undefined): string {
  const agent = userAgent ?? "";
  const browser = /\bEdg(?:e|A|iOS)?\//.test(agent)
    ? "Edge"
    : /\b(?:Firefox|FxiOS)\//.test(agent)
      ? "Firefox"
      : /\b(?:CriOS|Chrome|Chromium)\//.test(agent)
        ? "Chrome"
        : /\bSafari\//.test(agent)
          ? "Safari"
          : "Browser";
  const system = /\biPhone\b/.test(agent)
    ? "iPhone"
    : /\biPad\b/.test(agent)
      ? "iPad"
      : /\bAndroid\b/.test(agent)
        ? "Android"
        : /\bCrOS\b/.test(agent)
          ? "ChromeOS"
          : /\b(?:Macintosh|Mac OS X)\b/.test(agent)
            ? "macOS"
            : /\bWindows\b/.test(agent)
              ? "Windows"
              : /\bLinux\b/.test(agent)
                ? "Linux"
                : undefined;
  return system ? `${browser} on ${system}` : browser;
}

/** Binds the hash to the exact LAN origin, so a credential is worthless on any other origin. */
const credentialHash = (origin: string, credential: string) =>
  createHash("sha256").update(`code60-lan-device\n${origin}\n${credential}`).digest("hex");

/**
 * Remembered LAN devices. Only a hash of each device credential is
 * kept, in an owner-only file in the private gateway directory, so a device survives a backend
 * restart and Remote Access being turned off and on again.
 */
export class LanDevices {
  private devices: StoredLanDevice[] = [];
  /** The file as last read or written, for compare-and-swap writes; undefined when absent. */
  private written: LanDevicesFile | undefined;
  /** Why devices are unavailable; nothing is remembered or resumed while set. */
  private failure: "unreadable" | "newer" | undefined;
  private writes: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  constructor(
    root: string,
    private readonly now: () => number = Date.now,
    private readonly binding?: string,
  ) {
    this.path = join(root, binding ? "server-devices.json" : FILE_NAME);
  }

  async load(): Promise<void> {
    let value: unknown;
    try {
      value = await readPrivateJson(this.path, LAN_DEVICE_LIMITS.fileBytes);
    } catch (error) {
      if (fileCode(error) === "ENOENT") return;
      this.failure = "unreadable";
      return;
    }
    const format = (value as { format?: unknown } | null)?.format;
    if (typeof format === "number" && format > LAN_DEVICES_FORMAT) {
      // A newer Code60 wrote it: leave the file exactly as it is (VER-4.2.1).
      this.failure = "newer";
      return;
    }
    const parsed = (this.binding ? serverDevicesFileSchema : lanDevicesFileSchema).safeParse(value);
    if (!parsed.success) {
      this.failure = "unreadable";
      return;
    }
    this.written = parsed.data;
    if (this.binding && (!("binding" in parsed.data) || parsed.data.binding !== this.binding)) {
      // An installation key or origin change permanently retires the previous enrollments.
      await this.save([]);
      return;
    }
    this.devices = [...parsed.data.devices];
    await this.expire();
  }

  get error(): string | null {
    if (this.failure === "newer")
      return "Paired devices were saved by a newer version of Code60. Devices must pair with a code.";
    if (this.failure === "unreadable")
      return "Paired devices could not be read. Devices must pair with a code; Forget all starts a new list.";
    return null;
  }

  list(): StoredLanDevice[] {
    return [...this.devices].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  /** Remembers a device that just paired with a code; null when devices are unavailable. */
  remember(origin: string, userAgent: string | undefined) {
    return this.serial(async () => {
      if (this.failure) return null;
      const credential = randomBytes(32).toString("hex");
      const now = this.now();
      const device: StoredLanDevice = {
        id: randomUUID(),
        hash: credentialHash(origin, credential),
        origin,
        label: lanDeviceLabel(userAgent),
        pairedAt: now,
        lastSeenAt: now,
      };
      const kept = this.live(now)
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
        .slice(0, LAN_DEVICE_LIMITS.devices - 1);
      await this.save([...kept, device]);
      return { id: device.id, credential };
    });
  }

  /** The id of the device this credential belongs to on this exact origin, or null. */
  resume(origin: string, credential: string) {
    return this.serial(async () => {
      if (this.failure) return null;
      const now = this.now();
      await this.expireAt(now);
      const hash = credentialHash(origin, credential);
      const device = this.devices.find(
        (entry) => sameSecret(entry.hash, hash) && entry.origin === origin,
      );
      if (!device) return null;
      if (this.binding || now - device.lastSeenAt >= SEEN_WRITE_MS)
        await this.save(
          this.devices.map((entry) => (entry === device ? { ...entry, lastSeenAt: now } : entry)),
        );
      return device.id;
    });
  }

  /** Forgets one device or every device and returns the ids forgotten. */
  forget(target: { id: string } | { all: true }) {
    return this.serial(async () => {
      if ("all" in target) {
        if (this.failure === "newer")
          throw new Error(this.error ?? "Paired devices are unavailable.");
        const ids = this.devices.map((entry) => entry.id);
        if (this.failure === "unreadable") {
          await rm(this.path, { force: true });
          this.failure = undefined;
          this.written = undefined;
          this.devices = [];
          return ids;
        }
        if (ids.length) await this.save([]);
        return ids;
      }
      if (this.failure) throw new Error(this.error ?? "Paired devices are unavailable.");
      if (!this.devices.some((entry) => entry.id === target.id)) return [];
      await this.save(this.devices.filter((entry) => entry.id !== target.id));
      return [target.id];
    });
  }

  /** Forgets devices unused for the idle limit and returns their ids. */
  expire() {
    return this.serial(() => this.expireAt(this.now()));
  }

  private live(now: number) {
    return this.devices.filter((entry) => now - entry.lastSeenAt < LAN_DEVICE_LIMITS.idleMs);
  }

  private async expireAt(now: number) {
    if (this.failure) return [];
    const kept = this.live(now);
    if (kept.length === this.devices.length) return [];
    const expired = this.devices.filter((entry) => !kept.includes(entry)).map((entry) => entry.id);
    await this.save(kept);
    return expired;
  }

  private async save(devices: StoredLanDevice[]) {
    const next: LanDevicesFile = (
      this.binding ? serverDevicesFileSchema : lanDevicesFileSchema
    ).parse({
      ...(this.binding ? { binding: this.binding } : {}),
      format: LAN_DEVICES_FORMAT,
      devices,
    });
    await writePrivateJson(this.path, next, this.written, LAN_DEVICE_LIMITS.fileBytes);
    this.written = next;
    this.devices = [...devices];
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.writes.then(action);
    this.writes = task.catch(() => {});
    return task;
  }
}
