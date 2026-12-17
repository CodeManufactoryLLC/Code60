import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CredentialStorePort } from "../platform/index.js";
import {
  type CredentialBinding,
  McpCredentialVault,
  mcpSecurityFingerprint,
} from "./mcp-credentials.js";

let root: string, vault: McpCredentialVault;
let state: "available" | "locked" | "unavailable";
let native: CredentialStorePort;
let secrets: Map<string, string>;
const binding = (): CredentialBinding => ({
  targetId: "a".repeat(64),
  serverId: "docs",
  reference: "token",
  account: "binding",
  definition: {
    label: "Docs",
    enabled: false,
    type: "stdio",
    command: "node",
    args: ["server"],
    env: { TOKEN: { credentialRef: "token" } },
  },
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-vault-"));
  state = "available";
  secrets = new Map();
  native = vi.fn<CredentialStorePort>(async (request) => {
    if (state !== "available") return { status: state };
    const key = `${request.service}:${request.account}`;
    if (request.action === "set") secrets.set(key, request.secret);
    if (request.action === "delete") secrets.delete(key);
    return {
      status: "available",
      ...(request.action === "get" ? { secret: secrets.get(key) ?? null } : {}),
    };
  });
  vault = new McpCredentialVault(join(root, "vault"), native, () => {});
});
afterEach(async () => {
  await vault.close();
  await rm(root, { recursive: true, force: true });
});
it("persists only non-secret version metadata; label and enabled edits do not rebind credentials", async () => {
  const value = binding(),
    secret = `synthetic-${randomUUID()}`;
  await vault.put(value, secret, "persistent", randomUUID());
  expect((await vault.get(value)).secret).toBe(secret);
  value.definition.label = "New label";
  value.definition.enabled = true;
  expect((await vault.get(value)).secret).toBe(secret);
  expect(await readFile(join(root, "vault/metadata.json"), "utf8")).not.toContain(secret);
  expect([...secrets.keys()][0]).toMatch(/^code60\.mcp\.[a-f0-9-]{36}:[a-f0-9]{64}$/);
});
it("security changes, source moves, server IDs and account identities have independent namespaces", async () => {
  const value = binding();
  await vault.put(value, "synthetic", "persistent", randomUUID());
  const fingerprint = mcpSecurityFingerprint(value.definition);
  for (const variant of [
    { ...value, targetId: "b".repeat(64) },
    { ...value, serverId: "other" },
    { ...value, reference: "other" },
    { ...value, account: "other" },
    { ...value, definition: { ...value.definition, command: "different" } },
  ])
    await expect(vault.get(variant)).rejects.toMatchObject({ status: "required" });
  expect(mcpSecurityFingerprint({ ...value.definition, label: "Changed", enabled: true })).toBe(
    fingerprint,
  );
  if (value.definition.type !== "stdio") throw new Error("Expected stdio fixture");
  expect(mcpSecurityFingerprint({ ...value.definition, env: {} })).not.toBe(fingerprint);
});
it("keeps explicitly temporary entries in RAM only and never reactivates an older persistent head", async () => {
  const value = binding();
  await vault.put(value, "old-persistent", "persistent", randomUUID());
  vi.mocked(native).mockClear();
  await vault.put(value, "temporary-only", "temporary", randomUUID());
  expect(await vault.get(value)).toMatchObject({ secret: "temporary-only", storage: "temporary" });
  expect(native).not.toHaveBeenCalled();
  await vault.close();
  vault = new McpCredentialVault(join(root, "vault"), native, () => {});
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
  expect(await readFile(join(root, "vault/metadata.json"), "utf8")).not.toMatch(
    /temporary-only|old-persistent/,
  );
});
it.each(["locked", "unavailable"] as const)(
  "reports %s storage without a temporary fallback or write replay",
  async (failure) => {
    state = failure;
    const id = randomUUID(),
      value = binding();
    await expect(vault.put(value, "synthetic", "persistent", id)).rejects.toMatchObject({
      status: failure,
    });
    await expect(vault.put(value, "synthetic", "persistent", id)).rejects.toMatchObject({
      status: failure,
    });
    expect(native).toHaveBeenCalledOnce();
    await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
    expect(await readFile(join(root, "vault/metadata.json"), "utf8")).toContain(
      '"state":"pending"',
    );
  },
);
it("refuses conflicting secret reuse and verifies a durable identical write without writing again", async () => {
  const id = randomUUID(),
    value = binding();
  await vault.put(value, "synthetic", "persistent", id);
  await expect(vault.put(value, "different", "persistent", id)).rejects.toThrow("Conflicting");
  await vault.close();
  vault = new McpCredentialVault(join(root, "vault"), native, () => {});
  vi.mocked(native).mockClear();
  await vault.put(value, "synthetic", "persistent", id);
  expect(vi.mocked(native).mock.calls.every(([request]) => request.action === "get")).toBe(true);
  await expect(vault.put(value, "different", "persistent", id)).rejects.toThrow("Conflicting");
});
it("revokes immediately and retains an honest deletion tombstone while locked, including after restart", async () => {
  const value = binding();
  await vault.put(value, "synthetic", "persistent", randomUUID());
  state = "locked";
  await expect(vault.forget(value)).rejects.toMatchObject({ status: "uncertain" });
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
  await vault.close();
  state = "available";
  vault = new McpCredentialVault(join(root, "vault"), native, () => {});
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
  expect(secrets.size).toBe(1);
  expect(await readFile(join(root, "vault/metadata.json"), "utf8")).toContain("deletion-uncertain");
  await vault.forget(value);
  expect(secrets.size).toBe(0);
});
it("requires fresh entry after an unclean backend epoch instead of resurrecting uncertain authority", async () => {
  const value = binding();
  await vault.put(value, "synthetic", "persistent", randomUUID());
  await vault.close();
  const path = join(root, "vault/metadata.json"),
    metadata = JSON.parse(await readFile(path, "utf8"));
  metadata.clean = false;
  await writeFile(path, `${JSON.stringify(metadata)}\n`);
  vault = new McpCredentialVault(join(root, "vault"), native, () => {});
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
  expect(secrets.size).toBe(1);
});
it("blocks a second live writer and preserves first-owner credentials", async () => {
  const value = binding();
  await vault.put(value, "synthetic", "temporary", randomUUID());
  const second = new McpCredentialVault(join(root, "vault"), native, () => {});
  await expect(second.get(value)).rejects.toThrow();
  await expect(second.close()).rejects.toThrow();
  expect((await vault.get(value)).secret).toBe("synthetic");
});
it("does not activate a write that finishes after sign-out", async () => {
  const value = binding();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const perform = native;
  native = vi.fn<CredentialStorePort>(async (request, signal) => {
    if (request.action === "set") await gate;
    return perform(request, signal);
  });
  await vault.close();
  vault = new McpCredentialVault(join(root, "vault"), native, () => {});
  const writing = vault.put(value, "synthetic", "persistent", randomUUID());
  const rejected = expect(writing).rejects.toMatchObject({ status: "required" });
  await vi.waitFor(() => expect(native).toHaveBeenCalledOnce());
  const forgotten = vault.forget(value);
  release();
  await rejected;
  await forgotten;
  expect(secrets.size).toBe(0);
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
});

it("refuses cross-namespace private heads and inconsistent receipts before any native lookup", async () => {
  const value = binding();
  await vault.put(value, "synthetic", "persistent", randomUUID());
  await vault.close();
  const path = join(root, "vault/metadata.json"),
    original = JSON.parse(await readFile(path, "utf8"));
  const version = Object.keys(original.versions)[0]!;
  for (const corrupt of [
    { ...structuredClone(original), heads: { ["f".repeat(64)]: version } },
    {
      ...structuredClone(original),
      operations: { [randomUUID()]: { key: original.versions[version].key, version } },
    },
  ]) {
    const bytes = `${JSON.stringify(corrupt)}\n`;
    await writeFile(path, bytes);
    vi.mocked(native).mockClear();
    const broken = new McpCredentialVault(join(root, "vault"), native, () => {});
    await expect(broken.get(value)).rejects.toMatchObject({ status: "unavailable" });
    await expect(broken.close()).rejects.toThrow();
    expect(native).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(bytes);
  }
});
it("refuses a mismatched scope/reference even when a private head has the expected key", async () => {
  const value = binding();
  await vault.put(value, "synthetic", "persistent", randomUUID());
  await vault.close();
  const path = join(root, "vault/metadata.json"),
    metadata = JSON.parse(await readFile(path, "utf8"));
  const version = Object.keys(metadata.versions)[0]!;
  metadata.versions[version].scope = "f".repeat(64);
  await writeFile(path, JSON.stringify(metadata));
  vi.mocked(native).mockClear();
  vault = new McpCredentialVault(join(root, "vault"), native, () => {});
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
  expect(native).not.toHaveBeenCalled();
});
it("retires and deletes superseded persistent and temporary versions on rotation", async () => {
  const value = binding();
  await vault.put(value, "first-secret", "persistent", randomUUID());
  expect(secrets.size).toBe(1);
  await vault.put(value, "second-secret", "persistent", randomUUID());
  expect(secrets.size).toBe(1);
  expect((await vault.get(value)).secret).toBe("second-secret");
  const metadata = JSON.parse(await readFile(join(root, "vault/metadata.json"), "utf8"));
  expect(Object.keys(metadata.versions)).toHaveLength(1);
  expect(Object.keys(metadata.operations)).toHaveLength(1);

  await vault.put(value, "temp-1", "temporary", randomUUID());
  await vault.put(value, "temp-2", "temporary", randomUUID());
  expect((await vault.get(value)).secret).toBe("temp-2");
  const afterTemp = JSON.parse(await readFile(join(root, "vault/metadata.json"), "utf8"));
  // Only the active temporary version and the revoked persistent entry (untouched by temporary write) remain.
  expect(
    Object.values(afterTemp.versions).filter(
      (v: unknown) => (v as { storage: string }).storage === "temporary",
    ),
  ).toHaveLength(1);
});
it("never exposes a credential as active before post-persist validation succeeds and honors uncertain status", async () => {
  const value = binding();
  let calls = 0;
  let releasePostValidate!: () => void;
  const postValidateGate = new Promise<void>((resolve) => {
    releasePostValidate = resolve;
  });
  let reachedPostValidate!: () => void;
  const postValidateStarted = new Promise<void>((resolve) => {
    reachedPostValidate = resolve;
  });
  const writing = vault.put(value, "unvalidated-secret", "temporary", randomUUID(), async () => {
    calls++;
    if (calls === 3) {
      reachedPostValidate();
      await postValidateGate;
      throw new Error("post-persist validation failed");
    }
  });
  await postValidateStarted;
  // Concurrent get() while post-persist validate() is pending must NOT see "active".
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });
  releasePostValidate();
  await expect(writing).rejects.toMatchObject({ status: "uncertain" });
  await expect(vault.get(value)).rejects.toMatchObject({ status: "required" });

  // Marking the vault uncertain must prevent status() from reporting "active".
  await vault.put(value, "good-secret", "temporary", randomUUID());
  expect((await vault.status(value)).state).toBe("active");
  vault.markUncertain();
  expect((await vault.status(value)).state).toBe("entry-required");
});

it("stops counting finished request receipts once they expire, and dedupes until then", async () => {
  let elapsed = 0;
  // A frozen clock: only `elapsed` moves time, so expiry edges are exact.
  const started = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => started + elapsed);
  try {
    const value = binding();
    const fresh = new McpCredentialVault(join(root, "receipts"), native, () => {});
    try {
      // Refused writes settle without touching storage, so 4,096 of them fill the old cap fast.
      for (let index = 0; index < 4096; index++)
        await expect(fresh.put(value, "", "temporary", randomUUID())).rejects.toThrow(
          "Invalid credential value",
        );
      // Still within the expiry: the cap holds, and arrives as a rejected promise, not a throw.
      const refused = fresh.put(value, "synthetic", "temporary", randomUUID());
      await expect(refused).rejects.toThrow("Credential request receipt limit reached");

      elapsed += 300_000;
      const id = randomUUID();
      await fresh.put(value, "synthetic", "temporary", id);
      await fresh.put(value, "synthetic", "temporary", randomUUID());
      expect(await fresh.get(value)).toMatchObject({ secret: "synthetic" });

      const failing = randomUUID();
      const validate = vi.fn(async () => {
        throw new Error("Synthetic validation failure");
      });
      const first = fresh.put(value, "next", "temporary", failing, validate);
      await expect(first).rejects.toThrow("Synthetic validation failure");
      elapsed += 300_000 - 1;
      expect(fresh.put(value, "next", "temporary", failing, validate)).toBe(first);
      const conflict = fresh.put(value, "different", "temporary", failing, validate);
      await expect(conflict).rejects.toThrow("Conflicting credential request ID");
      expect(validate).toHaveBeenCalledTimes(1);
      // The failed result expires, so the same request runs again instead of failing forever.
      elapsed += 1;
      await expect(fresh.put(value, "next", "temporary", failing, validate)).rejects.toThrow(
        "Synthetic validation failure",
      );
      expect(validate).toHaveBeenCalledTimes(2);

      // An unfinished write keeps its receipt however long it runs; the repeat sweeps and joins it.
      let release: () => void = () => {};
      const slow = vi.fn(async () => {});
      slow.mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            release = done;
          }),
      );
      const unfinished = randomUUID();
      const running = fresh.put(value, "slow", "temporary", unfinished, slow);
      await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
      elapsed += 10 * 300_000;
      expect(fresh.put(value, "slow", "temporary", unfinished, slow)).toBe(running);
      release();
      await running;
      // One write validates three times; a second run of the request would have doubled that.
      expect(slow).toHaveBeenCalledTimes(3);
      expect(await fresh.get(value)).toMatchObject({ secret: "slow" });
    } finally {
      await fresh.close();
    }
  } finally {
    vi.restoreAllMocks();
  }
});
