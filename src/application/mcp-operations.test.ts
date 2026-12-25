import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { McpAuthentication } from "./mcp-authentication.js";
import type { McpManagement } from "./mcp-management.js";
import { McpOperations } from "./mcp-operations.js";
import type { McpRuntime } from "./mcp-runtime.js";

// The authentication fingerprint is a deliberately slow KDF; thousands of requests need a fast one.
vi.mock("node:crypto", async (original) => {
  const actual = await original<typeof import("node:crypto")>();
  const scrypt = (
    text: string,
    salt: Buffer,
    _length: number,
    done: (error: Error | null, key: Buffer) => void,
  ) => done(null, actual.createHash("sha256").update(salt).update(text).digest());
  return { ...actual, scrypt };
});

const OLD_CAP = 4096;
const EXPIRY_MS = 300_000;
const target = { scope: "user" as const, targetId: "a".repeat(64) };
const expectedRevision = "b".repeat(64);

let elapsed: number;
let operations: McpOperations;
let signOut: ReturnType<typeof vi.fn<(input: { serverId: string }) => Promise<object>>>;
let setEnabled: ReturnType<typeof vi.fn<(input: { serverId: string }) => Promise<object>>>;

const signOutRequest = (requestId = randomUUID(), serverId = "docs") => ({
  action: "sign-out",
  target,
  expectedRevision,
  serverId,
  requestId,
});
const enableRequest = (requestId = randomUUID(), serverId = "docs") => ({
  action: "enable",
  target,
  expectedRevision,
  serverId,
  enabled: true,
  requestId,
});

beforeEach(() => {
  elapsed = 0;
  // A frozen clock: only `elapsed` moves time, so expiry edges are exact.
  const started = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => started + elapsed);
  signOut = vi.fn(async () => ({ status: "signed-out" }));
  setEnabled = vi.fn(async () => ({ status: "saved" }));
  operations = new McpOperations(
    { authorizeRuntimeAddress: async () => {}, setEnabled } as unknown as McpManagement,
    {} as McpRuntime,
    { signOut, recheckOwners: () => {} } as unknown as McpAuthentication,
    {
      serialize: (operation) => operation(),
      confirm: async () => true,
      isClosing: () => false,
      sessionLabel: () => undefined,
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  {
    name: "authentication",
    send: (request: object) => operations.authenticate(request, "page"),
    request: signOutRequest,
    effect: () => signOut,
    success: { status: "signed-out" },
    limit: "Authentication request limit reached; restart the backend before more requests",
    conflict: "Conflicting authentication request ID",
  },
  {
    name: "runtime",
    send: (request: object) => operations.runtime(request, "page"),
    request: enableRequest,
    effect: () => setEnabled,
    success: { completed: true },
    limit: "MCP runtime request limit reached; restart the backend before more requests",
    conflict: "Conflicting MCP request ID",
  },
])(
  "$name request receipts dedupe within the expiry and stop counting once expired",
  async ({ send, request, effect, success, limit, conflict }) => {
    const first = randomUUID();
    await expect(send(request(first))).resolves.toEqual(success);
    for (let index = 1; index < OLD_CAP; index++) await send(request());
    expect(effect()).toHaveBeenCalledTimes(OLD_CAP);

    // Within the expiry the map is full of live receipts: a repeat dedupes, a new id is refused.
    await expect(send(request(first))).resolves.toEqual(success);
    await expect(send(request(first, "other"))).rejects.toThrow(conflict);
    await expect(send(request())).rejects.toThrow(limit);
    expect(effect()).toHaveBeenCalledTimes(OLD_CAP);

    // Request 4,097 and the one after it are accepted once the finished receipts expired.
    elapsed += EXPIRY_MS;
    await expect(send(request())).resolves.toEqual(success);
    await expect(send(request())).resolves.toEqual(success);
    expect(effect()).toHaveBeenCalledTimes(OLD_CAP + 2);
  },
);

it.each([
  {
    name: "authentication",
    send: (request: object) => operations.authenticate(request, "page"),
    request: signOutRequest,
    effect: () => signOut,
  },
  {
    name: "runtime",
    send: (request: object) => operations.runtime(request, "page"),
    request: enableRequest,
    effect: () => setEnabled,
  },
])("a failed $name result is replayed within the expiry and then expires", async (entry) => {
  const request = entry.request();
  entry.effect().mockRejectedValueOnce(new Error("Synthetic failure"));
  await expect(entry.send(request)).rejects.toThrow("Synthetic failure");
  elapsed += EXPIRY_MS - 1;
  await expect(entry.send(request)).rejects.toThrow("Synthetic failure");
  expect(entry.effect()).toHaveBeenCalledTimes(1);
  elapsed += 1;
  await expect(entry.send(request)).resolves.toBeDefined();
  expect(entry.effect()).toHaveBeenCalledTimes(2);
});

it.each([
  {
    name: "authentication",
    send: (request: object) => operations.authenticate(request, "page"),
    request: signOutRequest,
    effect: () => signOut,
    success: { status: "signed-out" },
  },
  {
    name: "runtime",
    send: (request: object) => operations.runtime(request, "page"),
    request: enableRequest,
    effect: () => setEnabled,
    success: { completed: true },
  },
])("an unfinished $name request keeps its receipt past the expiry", async (entry) => {
  let finish: (value: object) => void = () => {};
  entry.effect().mockImplementationOnce(
    () =>
      new Promise<object>((done) => {
        finish = done;
      }),
  );
  const request = entry.request();
  const first = entry.send(request);
  await vi.waitFor(() => expect(entry.effect()).toHaveBeenCalledTimes(1));

  // Far past the expiry, with other requests sweeping the map, the repeat still joins the first.
  elapsed += 10 * EXPIRY_MS;
  await entry.send(entry.request());
  const repeat = entry.send(request);
  expect(entry.effect()).toHaveBeenCalledTimes(2);
  finish(entry.name === "authentication" ? { status: "signed-out" } : {});
  await expect(first).resolves.toEqual(entry.success);
  await expect(repeat).resolves.toEqual(entry.success);
  expect(entry.effect()).toHaveBeenCalledTimes(2);
});

it("stops reading MCP targets for the health summary once its signal aborts", async () => {
  const user = { scope: "user" as const, targetId: "a".repeat(64) };
  const project = { scope: "project" as const, targetId: "c".repeat(64) };
  vi.spyOn(operations, "targets").mockResolvedValue({
    targets: [{ address: user }, { address: project }],
    unavailableProjects: 0,
  } as unknown as Awaited<ReturnType<McpOperations["targets"]>>);
  const controller = new AbortController();
  const read = vi.spyOn(operations, "read").mockImplementation(async () => {
    controller.abort(new Error("Health check timed out."));
    return { pendingRecovery: [], issues: [] } as unknown as Awaited<
      ReturnType<McpOperations["read"]>
    >;
  });
  await expect(operations.healthSummary(controller.signal)).rejects.toThrow(
    "Health check timed out.",
  );
  expect(read).toHaveBeenCalledTimes(1);
  // An already aborted signal reads no targets at all.
  read.mockClear();
  await expect(operations.healthSummary(controller.signal)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});
