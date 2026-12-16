import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LAST_PORT_FORMAT } from "../bridge/index.js";
import { privateDirectory, verifyPrivatePath } from "../platform/index.js";
import { readLastPort, saveLastPort } from "./last-port.js";

const posixOnly = it.runIf(process.platform !== "win32");
const owned: string[] = [];
afterEach(async () => {
  for (const directory of owned.splice(0)) await rm(directory, { recursive: true, force: true });
});
async function gatewayRoot() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-last-port-")));
  owned.push(directory);
  const root = join(directory, "gateway");
  await privateDirectory(root);
  return { root, path: join(root, "last-port.json") };
}

describe("last loopback port (SEC-1.1.1)", () => {
  it("stores only the port in an owner-only file and reads it back", async () => {
    const { root, path } = await gatewayRoot();
    const empty = await readLastPort(root);
    expect(empty).toEqual({ port: null, previous: undefined, unusable: false });
    await saveLastPort(root, 47994, empty);
    await expect(verifyPrivatePath(path, false)).resolves.toBeDefined();
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      format: LAST_PORT_FORMAT,
      port: 47994,
    });
    const saved = await readLastPort(root);
    expect(saved.port).toBe(47994);
    await saveLastPort(root, 51000, saved);
    expect((await readLastPort(root)).port).toBe(51000);
  });

  it("ignores a damaged file or a privileged port and replaces it", async () => {
    const { root, path } = await gatewayRoot();
    await saveLastPort(root, 47994, await readLastPort(root));
    for (const text of ["{not json", JSON.stringify({ format: LAST_PORT_FORMAT, port: 80 })]) {
      await writeFile(path, text);
      const damaged = await readLastPort(root);
      expect(damaged).toMatchObject({ port: null, unusable: true });
      await saveLastPort(root, 47995, damaged);
      expect((await readLastPort(root)).port).toBe(47995);
    }
    // A privileged port is never remembered.
    await saveLastPort(root, 80, await readLastPort(root));
    expect((await readLastPort(root)).port).toBe(47995);
  });

  posixOnly("ignores a file other users could change and writes a private one", async () => {
    const { root, path } = await gatewayRoot();
    await saveLastPort(root, 47994, await readLastPort(root));
    await chmod(path, 0o666);
    const unsafe = await readLastPort(root);
    expect(unsafe).toMatchObject({ port: null, unusable: true });
    await saveLastPort(root, 47996, unsafe);
    await expect(verifyPrivatePath(path, false)).resolves.toBeDefined();
    expect((await readLastPort(root)).port).toBe(47996);
  });

  it("leaves a file from a newer Code60 untouched", async () => {
    const { root, path } = await gatewayRoot();
    await saveLastPort(root, 47994, await readLastPort(root));
    const newer = JSON.stringify({ format: LAST_PORT_FORMAT + 1, port: 47994, extra: true });
    await writeFile(path, newer);
    const last = await readLastPort(root);
    expect(last).toMatchObject({ port: null, unusable: false });
    await saveLastPort(root, 47997, last);
    expect(await readFile(path, "utf8")).toBe(newer);
  });
});
