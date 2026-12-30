import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { ServerDeviceList } from "../bridge/index.js";
import { revokeServerDevice, ServerDevices, ServerDevicesView } from "./server-devices.js";

const session = {
  token: "a".repeat(64),
  generation: 1,
  controlling: true,
  version: "test",
  server: { name: "Workshop", deviceId: "my-device", controller: "my-device" },
};
const device = { origin: "https://workshop.test", pairedAt: 1, lastSeenAt: 2, sessions: 1 };
const list: ServerDeviceList = {
  controller: "my-device",
  error: null,
  devices: [
    { ...device, id: "my-device", label: "Firefox", remembered: true },
    { ...device, id: "other-device", label: "Chrome", remembered: false },
  ],
};
afterEach(() => vi.unstubAllGlobals());
it("identifies the controller and offers revocation only for another device or all devices", () => {
  vi.stubGlobal("window", { location: { host: "workshop.test" } });
  const props = {
    session,
    close() {},
    async signOut() {},
    list,
    setTarget() {},
    busy: false,
    error: "",
    async revoke() {},
  };
  const opening = renderToStaticMarkup(<ServerDevices {...props} />);
  expect(opening).toContain("Workshop");
  expect(opening).toContain("Sign out");
  expect(opening).not.toContain("Revoke all devices");
  const shown = renderToStaticMarkup(<ServerDevicesView {...props} target={undefined} />);
  expect(shown).toContain("In control");
  expect(shown).toContain("Remembered");
  expect(shown).toContain("Session only");
  expect(shown.match(/Revoke device/g)).toHaveLength(1);
  expect(shown).toContain("Revoke all devices");
  expect(shown).not.toContain(session.token);
  for (const target of [{ id: "other-device" }, { all: true as const }]) {
    const confirm = renderToStaticMarkup(<ServerDevicesView {...props} target={target} />);
    expect(confirm).toContain("Approved work continues");
    expect(confirm).toContain("Confirm revocation");
    expect(confirm).not.toContain("Sign out");
  }
});
it("reconciles a missing revocation reply with a fresh device list and never repeats the write", async () => {
  const writes: string[] = [];
  let current = list;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/server-devices") return Response.json(current);
    writes.push(path);
    return new Response("Bad gateway", { status: 502 });
  });
  const target = { id: "other-device" };
  await expect(revokeServerDevice(session, target)).rejects.toThrow("Check the device list");
  current = { ...list, devices: list.devices.slice(0, 1) };
  await expect(revokeServerDevice(session, target)).resolves.toEqual(current);
  await expect(revokeServerDevice(session, { all: true })).rejects.toThrow("Check the device list");
  expect(writes).toEqual(Array(3).fill("/api/server-revoke"));
});
