import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { GATEWAY_LIMITS } from "../bridge/index.js";
import { privateDirectory } from "../platform/index.js";
import {
  deviceCookie,
  readDeviceCookie,
  ServerAccess,
  ServerOperator,
  signedCommand,
} from "./server-access.js";
import { Sessions } from "./sessions.js";

const origin = "https://server.test:8443";
function installation() {
  const keys = generateKeyPairSync("ed25519");
  return {
    operator: new ServerOperator(
      keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    ),
    key: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "c60-access-")));
  roots.push(root);
  await privateDirectory(root);
  const { operator } = installation();
  const disconnected: string[] = [];
  let now = Date.now();
  const open = async (url = origin, owner = operator) => {
    const sessions = new Sessions(() => now);
    const access = new ServerAccess(root, url, "Test", owner, sessions, async (tokens) => {
      disconnected.push(...tokens);
    });
    await access.load();
    return { sessions, access, proof: () => sessions.proof(access.scope) };
  };
  return {
    open,
    advance: () => {
      now += GATEWAY_LIMITS.pairingMs;
    },
    disconnected,
    file: join(root, "server-devices.json"),
  };
}
it("accepts only a fresh operator signature over the exact action", () => {
  const { operator, key } = installation();
  expect(() => new ServerOperator(undefined)).toThrow("PUBLIC_KEY");
  const command = signedCommand(key, operator.challenge().challenge, "devices");
  expect(operator.authorize(command)).toBe("devices");
  expect(() => operator.authorize(command)).toThrow();
  const altered = signedCommand(key, operator.challenge().challenge, "pair");
  expect(() => operator.authorize({ ...altered, command: { all: true } })).toThrow();
  expect(() =>
    operator.authorize(
      signedCommand(installation().key, operator.challenge().challenge, "inspect"),
    ),
  ).toThrow();
  expect(() => signedCommand(key, "", "pair")).toThrow();
  const all = signedCommand(key, operator.challenge().challenge, { all: true });
  expect(operator.authorize(all)).toEqual({ all: true });
});
it("limits proof lifetime, isolates session-only devices, and revokes live tabs and pending codes", async () => {
  const { open, advance, disconnected, file } = await fixture();
  const { access, proof, sessions } = await open();
  const expired = proof();
  advance();
  await expect(access.pair(expired, undefined, true)).rejects.toThrow("expired");
  const once = proof();
  const temp = await access.pair(once, undefined, false);
  expect(temp.credential).toBeUndefined();
  await expect(access.pair(once, undefined, true)).rejects.toThrow("not recognized");
  const paired = await access.pair(proof(), "Chrome/1", true);
  const credential = paired.credential ?? "";
  expect(credential).toHaveLength(64);
  const cookie = deviceCookie(origin, credential);
  expect(cookie).toContain("Secure; HttpOnly; SameSite=Strict");
  expect(readDeviceCookie(origin, `extra=foo; ${cookie}`)).toBe(credential);
  expect(readDeviceCookie("https://server.test", cookie)).toBeUndefined();
  expect(readDeviceCookie(origin, deviceCookie(origin))).toBeUndefined();
  const tab = await access.resume(credential);
  expect(tab?.controlling).toBe(false);
  const list = await access.devices();
  expect(list.devices).toHaveLength(2);
  expect(list.devices[0]?.sessions).toBe(2);
  expect(JSON.stringify(list)).not.toContain(credential);
  expect(JSON.stringify(list)).not.toContain("hash");
  expect(await readFile(file, "utf8")).not.toContain(credential);
  const pending = proof();
  const id = paired.session.server?.deviceId ?? "";
  const [, resumed] = await Promise.all([access.revoke({ id }), access.resume(credential)]);
  expect(resumed).toBeNull();
  expect(disconnected).toEqual([paired.session.token, tab?.token]);
  expect(() => sessions.authenticate(paired.session.token, access.scope)).toThrow();
  await expect(access.pair(pending, undefined, false)).rejects.toThrow();
  expect(sessions.controlling).toBe(temp.session.token);
  expect((await access.revoke({ all: true })).devices).toEqual([]);
  expect(sessions.controlling).toBeUndefined();
  expect((await access.pair(proof(), undefined, false)).session.controlling).toBe(true);
});
it("remembers only the same installation and origin, with no revival on switching back", async () => {
  const { open } = await fixture();
  const first = await open();
  const paired = await first.access.pair(first.proof(), undefined, true);
  const credential = paired.credential ?? "";
  const next = await open();
  expect((await next.access.resume(credential))?.server).toEqual(paired.session.server);
  expect(await (await open("https://another.test")).access.resume(credential)).toBeNull();
  const again = await open();
  expect(await again.access.resume(credential)).toBeNull();
  const newPair = await again.access.pair(again.proof(), undefined, true);
  const replacement = await open(origin, installation().operator);
  expect(await replacement.access.resume(newPair.credential ?? "")).toBeNull();
});
it("preserves newer storage, refuses persistent access and still allows temporary recovery", async () => {
  const { open, file } = await fixture();
  const first = await open();
  await first.access.pair(first.proof(), undefined, true);
  const newer = JSON.stringify({ format: 999, devices: [] });
  await writeFile(file, newer);
  const { access, proof } = await open();
  await expect(access.pair(proof(), undefined, true)).rejects.toThrow("newer");
  const temporary = await access.pair(proof(), undefined, false);
  expect(temporary.session.controlling).toBe(true);
  expect((await access.revoke({ id: temporary.session.server?.deviceId ?? "" })).devices).toEqual(
    [],
  );
  await expect(access.revoke({ all: true })).rejects.toThrow("newer");
  expect(await readFile(file, "utf8")).toBe(newer);
});
