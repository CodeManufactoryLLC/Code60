import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LAN_DEVICE_LIMITS, LAN_DEVICES_FORMAT } from "../bridge/index.js";
import { privateDirectory, verifyPrivatePath } from "../platform/index.js";
import { LanDevices, lanDeviceLabel } from "./lan-devices.js";

const ORIGIN = "http://192.168.50.20:47994";
const OTHER = "http://192.168.50.21:47994";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const owned: string[] = [];
afterEach(async () => {
  for (const directory of owned.splice(0)) await rm(directory, { recursive: true, force: true });
});
async function gatewayRoot() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-lan-devices-")));
  owned.push(directory);
  const root = join(directory, "gateway");
  await privateDirectory(root);
  return root;
}
/** A clock the test moves by hand. */
function clock(start = 1_800_000_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("remembered LAN devices (SEC-1.4.22 to SEC-1.4.25)", () => {
  it("stores only an origin-bound hash in an owner-only file and survives a restart", async () => {
    const root = await gatewayRoot();
    const time = clock();
    const devices = new LanDevices(root, time.now);
    await devices.load();
    const paired = await devices.remember(ORIGIN, IPHONE);
    expect(paired?.credential).toMatch(/^[a-f0-9]{64}$/);
    const credential = String(paired?.credential);
    const path = join(root, "lan-devices.json");
    await expect(verifyPrivatePath(path, false)).resolves.toBeDefined();
    const text = await readFile(path, "utf8");
    expect(text).not.toContain(credential);
    expect(text).not.toContain("Mozilla");
    const file = JSON.parse(text);
    expect(file).toEqual({
      format: LAN_DEVICES_FORMAT,
      devices: [
        {
          id: paired?.id,
          hash: expect.stringMatching(/^[a-f0-9]{64}$/),
          origin: ORIGIN,
          label: "Safari on iPhone",
          pairedAt: time.now(),
          lastSeenAt: time.now(),
        },
      ],
    });

    // A restarted backend reads the same file and accepts the credential at the same origin only.
    const restarted = new LanDevices(root, time.now);
    await restarted.load();
    expect(await restarted.resume(ORIGIN, credential)).toBe(paired?.id);
    expect(await restarted.resume(OTHER, credential)).toBeNull();
    expect(await restarted.resume(ORIGIN, "0".repeat(64))).toBeNull();
    expect(restarted.error).toBeNull();
  });

  it("records use without rewriting on every tab and forgets devices unused for 30 days", async () => {
    const root = await gatewayRoot();
    const time = clock();
    const devices = new LanDevices(root, time.now);
    await devices.load();
    const kept = await devices.remember(ORIGIN, IPHONE);
    const idle = await devices.remember(ORIGIN, "Mozilla/5.0 (Linux; Android 15) Chrome/131.0");
    time.advance(LAN_DEVICE_LIMITS.idleMs - 60 * 60_000);
    expect(await devices.resume(ORIGIN, String(kept?.credential))).toBe(kept?.id);
    expect(devices.list().find((entry) => entry.id === kept?.id)?.lastSeenAt).toBe(time.now());
    time.advance(60 * 60_000);
    // The device not used since pairing is now 30 days idle and is forgotten, on disk as well.
    expect(await devices.resume(ORIGIN, String(idle?.credential))).toBeNull();
    expect(devices.list().map((entry) => entry.id)).toEqual([kept?.id]);
    const restarted = new LanDevices(root, time.now);
    await restarted.load();
    expect(restarted.list().map((entry) => entry.id)).toEqual([kept?.id]);
    time.advance(LAN_DEVICE_LIMITS.idleMs);
    expect(await restarted.expire()).toEqual([kept?.id]);
    expect(restarted.list()).toEqual([]);
  });

  it("forgets one device or all of them, and keeps at most the device limit", async () => {
    const root = await gatewayRoot();
    const time = clock();
    const devices = new LanDevices(root, time.now);
    await devices.load();
    const first = await devices.remember(ORIGIN, IPHONE);
    const remembered = [first];
    for (let index = 1; index < LAN_DEVICE_LIMITS.devices; index++) {
      time.advance(1_000);
      remembered.push(await devices.remember(ORIGIN, IPHONE));
    }
    time.advance(1_000);
    const newest = await devices.remember(ORIGIN, IPHONE);
    // Pairing one more forgets the device unused the longest.
    expect(devices.list()).toHaveLength(LAN_DEVICE_LIMITS.devices);
    expect(await devices.resume(ORIGIN, String(first?.credential))).toBeNull();
    expect(await devices.forget({ id: String(newest?.id) })).toEqual([newest?.id]);
    expect(await devices.forget({ id: String(newest?.id) })).toEqual([]);
    expect(await devices.resume(ORIGIN, String(newest?.credential))).toBeNull();
    expect(await devices.forget({ all: true })).toHaveLength(LAN_DEVICE_LIMITS.devices - 1);
    expect(await devices.resume(ORIGIN, String(remembered[1]?.credential))).toBeNull();
    const restarted = new LanDevices(root, time.now);
    await restarted.load();
    expect(restarted.list()).toEqual([]);
  });

  it("leaves a newer file untouched and lets Forget all replace an unreadable one", async () => {
    const root = await gatewayRoot();
    const path = join(root, "lan-devices.json");
    const newer = `${JSON.stringify({ format: LAN_DEVICES_FORMAT + 1, devices: [] })}\n`;
    const writer = new LanDevices(root);
    await writer.load();
    // Leave an empty owner-only file behind, then replace its contents as a newer Code60 would.
    await writer.remember(ORIGIN, IPHONE);
    await writer.forget({ all: true });
    await writeFile(path, newer, { flag: "w" });
    const devices = new LanDevices(root);
    await devices.load();
    expect(devices.error).toContain("newer version");
    expect(await devices.remember(ORIGIN, IPHONE)).toBeNull();
    await expect(devices.forget({ all: true })).rejects.toThrow("newer version");
    expect(await readFile(path, "utf8")).toBe(newer);

    await writeFile(path, "{not json", { flag: "w" });
    const damaged = new LanDevices(root);
    await damaged.load();
    expect(damaged.error).toContain("could not be read");
    expect(await damaged.remember(ORIGIN, IPHONE)).toBeNull();
    expect(await damaged.forget({ all: true })).toEqual([]);
    expect(damaged.error).toBeNull();
    expect(await damaged.remember(ORIGIN, IPHONE)).not.toBeNull();
  });

  it("labels devices from a fixed vocabulary, never the raw user agent", () => {
    expect(lanDeviceLabel(IPHONE)).toBe("Safari on iPhone");
    expect(lanDeviceLabel("Mozilla/5.0 (iPad; CPU OS 18_0) CriOS/131.0 Safari/604.1")).toBe(
      "Chrome on iPad",
    );
    expect(
      lanDeviceLabel("Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36 Edg/131.0"),
    ).toBe("Edge on Windows");
    expect(lanDeviceLabel("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Firefox/133.0")).toBe(
      "Firefox on Linux",
    );
    expect(lanDeviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15")).toBe(
      "Safari on macOS",
    );
    expect(lanDeviceLabel("Mozilla/5.0 (X11; CrOS x86_64) Chrome/131.0")).toBe(
      "Chrome on ChromeOS",
    );
    expect(lanDeviceLabel("<script>alert(1)</script>")).toBe("Browser");
    expect(lanDeviceLabel(undefined)).toBe("Browser");
  });
});
