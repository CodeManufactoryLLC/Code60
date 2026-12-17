import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostPlatform } from "../platform/index.js";
import { CredentialFailure } from "./mcp-credentials.js";
import { McpRuntime, type McpRuntimePorts, type McpRuntimeSnapshot } from "./mcp-runtime.js";

const targetId = "a".repeat(64);
const projectId = "b".repeat(64);
const revision = "c".repeat(64);
const nextRevision = "d".repeat(64);
const definition = {
  label: "Fixture",
  enabled: true,
  type: "stdio" as const,
  command: "synthetic",
  args: [],
  env: {},
};
const snapshot = (): McpRuntimeSnapshot => ({
  role: "relay",
  user: { targetId, revision, document: { version: 1, servers: { fixture: definition } } },
});
describe("MCP runtime ownership and policy", () => {
  let directory: string;
  let runtime: McpRuntime;
  let exposures: Parameters<McpRuntimePorts["expose"]>[0][];
  let inputs: Parameters<McpRuntimePorts["connect"]>[0][];
  let ports: McpRuntimePorts;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "code60-mcp-runtime-"));
    inputs = [];
    exposures = [];
    ports = {
      async connect(input) {
        inputs.push(input);
        return {
          tools: [{ name: "tool" }],
          call: async () => ({ content: [] }),
          close: async () => {},
        };
      },
      async expose(input) {
        exposures.push(input);
        return {
          descriptor: {
            type: "stdio",
            name: input.id,
            command: "/fixed-adapter",
            args: [],
            env: [],
          },
          revoke: async () => {},
        };
      },
    };
    runtime = new McpRuntime(join(directory, "runtime"), ports, () => {}, {
      PATH: "/approved/path",
    });
  });
  afterEach(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  const controls = () => ({
    idle: () => true,
    canRestore: () => true,
    reconnect: vi.fn(async () => {}),
  });
  const context = () => ({
    runId: randomUUID(),
    provider: "fixture",
    cwd: "/actual/worker-worktree",
    controls: controls(),
  });
  it("uses actual execution cwd but canonical project configuration and exact-revision approval", async () => {
    const value = snapshot();
    value.role = "worker";
    value.project = {
      projectId,
      revision,
      document: { version: 1, servers: { fixture: { ...definition, command: "project-command" } } },
    };
    const factory = runtime.factory(
      async () => value,
      () => {},
    );
    const blocked = await factory(context());
    expect(blocked.servers).toEqual([]);
    expect(inputs).toEqual([]);
    await runtime.approve(projectId, revision, randomUUID(), true);
    const active = await factory(context());
    expect(active.servers).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      cwd: "/actual/worker-worktree",
      definition: { command: "project-command" },
    });
    // Windows keeps access in lists, not mode bits: there the host port judges the same privacy.
    if (process.platform === "win32")
      expect(
        hostPlatform().ownerOnly(
          join(directory, "runtime/trust.json"),
          await stat(join(directory, "runtime/trust.json")),
        ),
      ).toBe(true);
    else expect((await stat(join(directory, "runtime/trust.json"))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(directory, "runtime/trust.json"), "utf8")).not.toContain(
      "project-command",
    );
    value.project.revision = nextRevision;
    expect((await factory(context())).servers).toEqual([]);
    value.project.document.servers.fixture!.enabled = false;
    await runtime.approve(projectId, nextRevision, randomUUID(), true);
    expect((await factory(context())).servers).toEqual([]);
    expect(inputs).toHaveLength(1);
    expect(runtime.status(projectId).flatMap((session) => session.connectors)[0]?.revision).toBe(
      revision,
    );
  });
  it.each([
    "scheduler",
    "provider-verification",
    "memory-helper",
    "search-helper",
    "isolated-helper",
  ] as const)("excludes %s", async (role) => {
    const value = snapshot();
    value.role = role;
    const resources = await runtime.factory(
      async () => value,
      () => {},
    )(context());
    expect(resources.servers).toEqual([]);
    expect(inputs).toEqual([]);
  });
  it("keeps unresolved references and OAuth separate from enablement/approval", async () => {
    const value = snapshot();
    value.user.document.servers.fixture = {
      ...definition,
      env: { TOKEN: { credentialRef: "token" } },
    };
    value.user.document.servers.oauth = {
      type: "http",
      label: "OAuth",
      enabled: true,
      url: "https://example.invalid/mcp",
      headers: {},
      auth: { type: "oauth", scopes: [] },
    };
    const warnings: string[] = [];
    const resources = await runtime.factory(
      async () => value,
      (message) => warnings.push(message),
    )(context());
    expect(resources.servers).toEqual([]);
    expect(inputs).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(
      runtime.status(targetId)[0]?.connectors.map((connector) => connector.connection),
    ).toEqual(["authentication-required", "authentication-required"]);
  });
  it("rejects late completions after cancellation, while a fresh turn gets fresh authority", async () => {
    let complete!: (value: unknown) => void;
    let callSignal: AbortSignal | undefined;
    ports.connect = async () => ({
      tools: [{ name: "tool", annotations: { readOnlyHint: true } }],
      close: async () => {},
      call: async (_name, _args, signal) => {
        callSignal = signal;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    });
    const resources = await runtime.factory(
      async () => snapshot(),
      () => {},
    )(context());
    const exposure = exposures[0]!;
    await expect(exposure.call("tool", {}, new AbortController().signal)).rejects.toThrow(
      "not authorized",
    );
    resources.beginTurn(Date.now() + 10_000);
    const pending = exposure.call("tool", {}, new AbortController().signal);
    resources.endTurn();
    expect(callSignal?.aborted).toBe(true);
    resources.beginTurn(Date.now() + 10_000);
    complete({ content: [] });
    await expect(pending).rejects.toThrow("must not be replayed");
    await resources.close();
    await expect(exposure.call("tool", {}, new AbortController().signal)).rejects.toThrow(
      "not authorized",
    );
  });
  it.each(["credential", "unauthorized", "scope"] as const)(
    "reports %s failures during an authorized turn without replaying work",
    async (origin) => {
      await runtime.close();
      const beforeCall = vi.fn(async () => {
        if (origin === "credential") throw new CredentialFailure("required");
      });
      const business = vi.fn(async () => {
        throw Object.assign(new Error("private upstream output"), {
          mcpFailure: { code: origin === "scope" ? "scope" : "authentication", stage: "call" },
        });
      });
      ports.connect = async () => ({
        tools: [{ name: "tool" }],
        call: business,
        close: async () => {},
      });
      runtime = new McpRuntime(
        join(directory, "credential-runtime"),
        ports,
        () => {},
        {},
        { prepare: async () => ({ environment: {}, headers: {}, beforeCall }) },
      );
      const value = snapshot();
      value.user.document.servers.fixture = {
        ...definition,
        env: { TOKEN: { credentialRef: "token" } },
      };
      const resources = await runtime.factory(
        async () => value,
        () => {},
      )(context());
      resources.beginTurn(Date.now() + 10_000);
      await expect(exposures[0]!.call("tool", {}, new AbortController().signal)).rejects.toThrow(
        origin === "scope" ? "MCP_SCOPE" : "Authentication required",
      );
      expect(business).toHaveBeenCalledTimes(origin === "credential" ? 0 : 1);
      expect(runtime.authenticationObservation(targetId, "fixture", revision)).toBe(
        origin === "scope" ? "failed" : "required",
      );
      expect(runtime.failureStatus(targetId)).toEqual([
        {
          code: origin === "scope" ? "scope" : "authentication",
          stage: origin === "credential" ? "authentication" : "call",
        },
      ]);
      await expect(exposures[0]!.call("tool", {}, new AbortController().signal)).rejects.toThrow(
        "not authorized",
      );
      expect(business).toHaveBeenCalledTimes(origin === "credential" ? 0 : 1);
      await resources.close();
    },
  );
  it("requires idle/supported restoration, previews every affected connector and replays a connection action only once", async () => {
    let idle = false;
    let supported = false;
    const reconnect = vi.fn(async () => {});
    const value = snapshot();
    value.user.document.servers.second = { ...definition };
    await runtime.factory(
      async () => value,
      () => {},
    )({ ...context(), controls: { idle: () => idle, canRestore: () => supported, reconnect } });
    const generation = runtime.status(targetId)[0]!.sessionGeneration;
    expect(() => runtime.preview(targetId, generation, "reconnect", ["fixture"])).toThrow("idle");
    idle = true;
    expect(() => runtime.preview(targetId, generation, "reconnect", ["fixture"])).toThrow(
      "must be able to reload it",
    );
    supported = true;
    expect(runtime.preview(targetId, generation, "reconnect", ["fixture"]).connectors).toHaveLength(
      2,
    );
    const id = randomUUID();
    await runtime.connectionAction(
      targetId,
      generation,
      "reconnect",
      ["fixture"],
      id,
      async () => {},
    );
    await runtime.connectionAction(targetId, generation, "reconnect", ["fixture"], id, async () => {
      throw new Error();
    });
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(() =>
      runtime.connectionAction(targetId, generation, "disconnect", ["fixture"], id, async () => {}),
    ).toThrow("Conflicting");
  });
  it("retains exact-revision approvals privately across restart and invalidates identity/revision changes", async () => {
    const id = randomUUID();
    await runtime.approve(projectId, revision, id, true);
    await runtime.close();
    runtime = new McpRuntime(join(directory, "runtime"), ports, () => {}, {});
    expect(await runtime.approval(projectId, revision)).toBe(true);
    expect(await runtime.approval(targetId, revision)).toBe(false);
    expect(await runtime.approval(projectId, nextRevision)).toBe(false);
    await runtime.approve(projectId, revision, id, true, async () => {
      throw new Error("Must not re-approve on replay");
    });
    await expect(runtime.approve(projectId, revision, id, false)).rejects.toThrow("Conflicting");
  });
  it("caps concurrent initialization at four and drains page-owned tests on detach/shutdown", async () => {
    let active = 0;
    let peak = 0;
    ports.connect = async ({ signal }) => {
      active++;
      peak = Math.max(peak, active);
      try {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
        });
        throw new Error();
      } finally {
        active--;
      }
    };
    const tests = Array.from({ length: 7 }, () =>
      runtime.test({
        targetId,
        serverId: "fixture",
        revision,
        definition,
        cwd: directory,
        page: "page",
        requestId: randomUUID(),
      }),
    );
    await expect.poll(() => active).toBe(4);
    runtime.detach("other-page");
    expect(active).toBe(4);
    runtime.detach("page");
    expect((await Promise.all(tests)).every((result) => result.connection === "cancelled")).toBe(
      true,
    );
    expect(peak).toBe(4);
    expect(active).toBe(0);
  });
  it("refuses excess connections without evicting existing instances", async () => {
    const value = snapshot();
    value.user.document.servers = Object.fromEntries(
      Array.from({ length: 64 }, (_, index) => [`server-${index}`, { ...definition }]),
    );
    const resources = [];
    for (let index = 0; index < 4; index++)
      resources.push(
        await runtime.factory(
          async () => value,
          () => {},
        )(context()),
      );
    expect(inputs).toHaveLength(256);
    const warnings: string[] = [];
    const excess = await runtime.factory(
      async () => snapshot(),
      (warning) => warnings.push(warning),
    )(context());
    expect(excess.servers).toEqual([]);
    expect(inputs).toHaveLength(256);
    expect(
      runtime
        .status(targetId)
        .flatMap((session) => session.connectors)
        .filter((connector) => connector.connection === "connected"),
    ).toHaveLength(256);
    expect(warnings).toHaveLength(1);
    await Promise.all(resources.map((resource) => resource.close()));
  });
  it("binds reviewed reconnection to its page and all captured configuration, while disconnect remains possible after malformed replacement", async () => {
    let invalid = false;
    const value = snapshot();
    await runtime.factory(
      async () => {
        if (invalid) throw new Error("invalid document");
        return value;
      },
      () => {},
    )(context());
    const generation = runtime.status(targetId)[0]!.sessionGeneration;
    const reviewed = await runtime.review(targetId, generation, "reconnect", ["fixture"], "page");
    await expect(
      runtime.validateReview(reviewed.previewId, "other-page", targetId, generation, "reconnect", [
        "fixture",
      ]),
    ).rejects.toThrow("expired");
    value.user.revision = nextRevision;
    await expect(
      runtime.validateReview(reviewed.previewId, "page", targetId, generation, "reconnect", [
        "fixture",
      ]),
    ).rejects.toThrow("changed");
    invalid = true;
    const disconnect = await runtime.review(
      targetId,
      generation,
      "disconnect",
      ["fixture"],
      "page",
    );
    await runtime.validateReview(disconnect.previewId, "page", targetId, generation, "disconnect", [
      "fixture",
    ]);
    await runtime.connectionAction(
      targetId,
      generation,
      "disconnect",
      ["fixture"],
      randomUUID(),
      async () => {},
    );
    expect(runtime.status(targetId)[0]?.connectors[0]?.connection).toBe("disconnected");
  });
  it("retains cleanup ownership and reports uncertainty until verification succeeds", async () => {
    let available = false;
    const cleanup = vi.fn(async () => {
      if (!available) throw new Error("unverified group");
    });
    ports.connect = async () => {
      throw Object.assign(new Error("failed setup"), { cleanup });
    };
    await runtime.factory(
      async () => snapshot(),
      () => {},
    )(context());
    expect(runtime.status(targetId)[0]?.connectors[0]?.connection).toBe("cleanup-unresolved");
    await expect(runtime.close()).rejects.toThrow("cleanup remains unresolved");
    available = true;
    await runtime.close();
    expect(cleanup.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
  it("explicitly verifies only retained cleanup, remains revoked, and never starts or replays work", async () => {
    let available = false;
    const cleanup = vi.fn(async () => {
      if (!available) throw new Error("private cleanup text");
    });
    ports.connect = vi.fn(async () => {
      throw Object.assign(new Error("private server output"), {
        cleanup,
        mcpFailure: { code: "network", stage: "initialize" },
      });
    });
    const warn = vi.fn();
    await runtime.factory(async () => snapshot(), warn)(context());
    expect(runtime.cleanupCount(targetId)).toBe(1);
    const calls = cleanup.mock.calls.length;
    expect(await runtime.verifyCleanup(projectId)).toBe(0);
    expect(cleanup).toHaveBeenCalledTimes(calls);
    expect(await runtime.verifyCleanup(targetId)).toBe(1);
    available = true;
    expect(await runtime.verifyCleanup(targetId)).toBe(0);
    expect(runtime.status(targetId)[0]?.connectors[0]?.connection).toBe("disconnected");
    expect(ports.connect).toHaveBeenCalledTimes(1);
    expect(exposures).toHaveLength(0);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private server|private cleanup/);
  });
  it("keeps a failed connector reported as failed after it is closed", async () => {
    ports.connect = async () => ({
      tools: [{ name: "tool" }],
      call: async () => {
        throw Object.assign(new Error("private upstream output"), {
          mcpFailure: { code: "network", stage: "call" },
        });
      },
      close: async () => {},
    });
    const resources = await runtime.factory(
      async () => snapshot(),
      () => {},
    )(context());
    resources.beginTurn(Date.now() + 10_000);
    await expect(exposures[0]!.call("tool", {}, new AbortController().signal)).rejects.toThrow();
    await vi.waitFor(() =>
      expect(runtime.status(targetId)[0]?.connectors[0]?.connection).toBe("failed"),
    );
    expect(runtime.observation(targetId, "fixture", revision)).toBe("failed");
    await resources.close();
    expect(runtime.observation(targetId, "fixture", revision)).toBe("failed");
  });
  it("forgets a closed session once verification resolves its retained cleanup", async () => {
    let available = false;
    ports.connect = async () => ({
      tools: [{ name: "tool" }],
      call: async () => ({ content: [] }),
      close: async () => {
        if (!available) throw new Error("unverified group");
      },
    });
    const resources = await runtime.factory(
      async () => snapshot(),
      () => {},
    )(context());
    await expect(resources.close()).rejects.toThrow("cleanup remains unresolved");
    expect(runtime.cleanupCount(targetId)).toBe(1);
    expect(runtime.status(targetId)).toHaveLength(1);
    available = true;
    expect(await runtime.verifyCleanup(targetId)).toBe(0);
    expect(runtime.status(targetId)).toEqual([]);
    // A later session for the same target starts normally.
    const next = await runtime.factory(
      async () => snapshot(),
      () => {},
    )(context());
    expect(runtime.status(targetId)).toHaveLength(1);
    await next.close();
  });
  it("retains discovery-test cleanup separately and coalesces simultaneous verification", async () => {
    let available = false;
    const cleanup = vi.fn(async () => {
      if (!available) throw new Error("unavailable");
    });
    ports.connect = vi.fn(async () => ({ tools: [], call: async () => ({}), close: cleanup }));
    const request = {
      targetId,
      serverId: "fixture",
      revision,
      definition,
      cwd: directory,
      page: "page",
      requestId: randomUUID(),
    };
    await expect(runtime.test(request)).rejects.toThrow("cleanup");
    expect(runtime.cleanupCount(targetId)).toBe(1);
    available = true;
    const before = cleanup.mock.calls.length;
    expect(
      await Promise.all([runtime.verifyCleanup(targetId), runtime.verifyCleanup(targetId)]),
    ).toEqual([0, 0]);
    expect(cleanup).toHaveBeenCalledTimes(before + 1);
    expect(runtime.cleanupCount(targetId)).toBe(0);
    expect(ports.connect).toHaveBeenCalledTimes(1);
  });
  it("uses prototype-free binding maps and rejects transport-owned HTTP headers", async () => {
    const value = snapshot();
    value.user.document.servers.fixture = {
      ...definition,
      env: { constructor: { value: "explicit literal" } },
    };
    const resources = await runtime.factory(
      async () => value,
      () => {},
    )(context());
    expect(inputs[0]?.environment.constructor).toBe("explicit literal");
    expect(Object.getPrototypeOf(inputs[0]?.environment)).toBeNull();
    await resources.close();
    for (const name of ["Host", "Mcp-Method", "TE", "Trailer", "Keep-Alive", "Proxy-Connection"]) {
      const invalid = snapshot();
      invalid.user.document.servers.fixture = {
        label: "HTTP",
        enabled: true,
        type: "http",
        url: "https://example.invalid/mcp",
        headers: { [name]: { value: "forbidden" } },
        auth: { type: "none" },
      };
      expect(
        (
          await runtime.factory(
            async () => invalid,
            () => {},
          )(context())
        ).servers,
      ).toEqual([]);
    }
    expect(inputs).toHaveLength(1);
  });
  describe("per-revision facts", () => {
    const at = (rev: string, servers: Record<string, typeof definition>) => async () =>
      ({
        role: "relay",
        user: { targetId, revision: rev, document: { version: 1, servers } },
      }) as McpRuntimeSnapshot;
    const open = (capture: () => Promise<McpRuntimeSnapshot>) =>
      runtime.factory(capture, () => {})(context());
    const facts = (server: string, rev: string) => ({
      connection: runtime.observation(targetId, server, rev),
      authentication: runtime.authenticationObservation(targetId, server, rev),
    });
    const failing = () => {
      ports.connect = async () => {
        throw Object.assign(new Error("private upstream output"), {
          mcpFailure: { code: "network", stage: "initialize" },
        });
      };
    };

    it("drops an old revision's facts when the server's revision changes and keeps the current ones", async () => {
      failing();
      await open(at(revision, { fixture: definition }));
      expect(facts("fixture", revision)).toEqual({
        connection: "failed",
        authentication: "not-required",
      });
      expect(runtime.failureStatus(targetId)).toHaveLength(1);
      ports.connect = async () => ({ tools: [], call: async () => ({}), close: async () => {} });
      await open(at(nextRevision, { fixture: definition }));
      expect(facts("fixture", revision)).toEqual({
        connection: "not-tested",
        authentication: "not-checked",
      });
      expect(facts("fixture", nextRevision)).toEqual({
        connection: "connected",
        authentication: "not-required",
      });
      expect(runtime.failureStatus(targetId)).toEqual([]);
      // Opening the same revision again keeps what is known about it.
      await open(at(nextRevision, { fixture: definition }));
      expect(facts("fixture", nextRevision).connection).toBe("connected");
    });

    it("drops a removed server's facts and keeps the remaining server's current ones", async () => {
      failing();
      await open(at(revision, { fixture: definition, other: definition }));
      expect(runtime.failureStatus(targetId)).toHaveLength(2);
      await open(at(nextRevision, { other: definition }));
      expect(facts("fixture", revision).connection).toBe("not-tested");
      expect(facts("other", revision).connection).toBe("not-tested");
      expect(facts("other", nextRevision).connection).toBe("failed");
      expect(runtime.failureStatus(targetId)).toHaveLength(1);
    });

    it("keeps another target's facts and drops a late write from a session on an old revision", async () => {
      const first = await open(at(revision, { fixture: definition }));
      runtime.noteTest(projectId, "fixture", revision, "failed");
      await open(at(nextRevision, { fixture: definition }));
      // The old session closes after the change; its revision is no longer recorded.
      await first.close();
      expect(facts("fixture", revision).connection).toBe("not-tested");
      expect(facts("fixture", nextRevision).connection).toBe("connected");
      expect(runtime.observation(projectId, "fixture", revision)).toBe("failed");
    });

    it("keeps the newer revision when a read that started earlier finishes later", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // This session reads the old revision, then stalls before it is noted.
      const slow = open(async () => {
        const value = await at(revision, { fixture: definition })();
        await gate;
        return value;
      });
      await open(at(nextRevision, { fixture: definition }));
      release();
      await slow;
      expect(facts("fixture", nextRevision).connection).toBe("connected");
      expect(facts("fixture", revision).connection).toBe("not-tested");
      // Writes for the current revision are still recorded.
      runtime.noteTest(targetId, "fixture", nextRevision, "failed");
      expect(facts("fixture", nextRevision).connection).toBe("failed");
    });

    it("drops older facts when a discovery test runs against a new revision", async () => {
      runtime.noteTest(targetId, "fixture", revision, "failed");
      runtime.noteTest(targetId, "other", revision, "connected");
      const request = {
        targetId,
        serverId: "fixture",
        revision: nextRevision,
        definition,
        cwd: directory,
        page: "page",
        requestId: randomUUID(),
      };
      expect(await runtime.test(request)).toEqual({ connection: "connected", tools: 1 });
      runtime.noteTest(targetId, "fixture", nextRevision, "connected");
      expect(facts("fixture", revision).connection).toBe("not-tested");
      expect(facts("fixture", nextRevision).connection).toBe("connected");
      // Only the tested server is known to have changed.
      expect(facts("other", revision).connection).toBe("connected");
    });
  });
  it("records test outcomes once per identical request and never silently relaunches an uncertain cleanup", async () => {
    const request = {
      targetId,
      serverId: "fixture",
      revision,
      definition,
      cwd: directory,
      page: "page",
      requestId: randomUUID(),
    };
    expect(await runtime.test(request)).toEqual({ connection: "connected", tools: 1 });
    expect(await runtime.test(request)).toEqual({ connection: "connected", tools: 1 });
    expect(inputs).toHaveLength(1);
    expect(() => runtime.test({ ...request, cwd: "/different" })).toThrow("Conflicting");
  });
  describe("request receipts", () => {
    let elapsed: number;
    beforeEach(() => {
      elapsed = 0;
      // A frozen clock: only `elapsed` moves time, so expiry edges are exact.
      const started = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => started + elapsed);
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });
    it("stops counting finished connection actions once they expire, and dedupes until then", async () => {
      const generation = randomUUID();
      const validate = vi.fn(async () => {
        throw new Error("Synthetic validation failure");
      });
      const action = (id: string, kind: "reconnect" | "disconnect" = "reconnect") =>
        runtime.connectionAction(targetId, generation, kind, ["fixture"], id, validate);
      const first = randomUUID();
      await expect(action(first)).rejects.toThrow("Synthetic validation failure");
      for (let index = 1; index < 4096; index++)
        await expect(action(randomUUID())).rejects.toThrow("Synthetic validation failure");
      expect(validate).toHaveBeenCalledTimes(4096);

      // Within the expiry: a repeat replays the failure, a new id still meets the cap.
      elapsed += 300_000 - 1;
      await expect(action(first)).rejects.toThrow("Synthetic validation failure");
      expect(() => action(first, "disconnect")).toThrow("Conflicting MCP request ID");
      expect(() => action(randomUUID())).toThrow(
        "MCP action receipt limit reached; start a new backend before more connection actions",
      );
      expect(validate).toHaveBeenCalledTimes(4096);

      // Past the expiry the failed result is gone and request 4,097 and its successor are accepted.
      elapsed += 1;
      await expect(action(first)).rejects.toThrow("Synthetic validation failure");
      await expect(action(randomUUID())).rejects.toThrow("Synthetic validation failure");
      expect(validate).toHaveBeenCalledTimes(4098);
    });
    it("stops counting finished tests once they expire, and dedupes until then", async () => {
      const request = (requestId = randomUUID()) => ({
        targetId,
        serverId: "fixture",
        revision,
        definition,
        cwd: directory,
        page: "page",
        requestId,
      });
      const connect = ports.connect;
      ports.connect = async () => {
        throw new Error("Synthetic connection failure");
      };
      const failed = request();
      expect(await runtime.test(failed)).toMatchObject({ connection: "failed" });
      ports.connect = connect;
      for (let index = 1; index < 4096; index++)
        expect(await runtime.test(request())).toEqual({ connection: "connected", tools: 1 });
      expect(inputs).toHaveLength(4095);

      elapsed += 300_000 - 1;
      expect(await runtime.test(failed)).toMatchObject({ connection: "failed" });
      expect(() => runtime.test({ ...failed, cwd: "/different" })).toThrow(
        "Conflicting MCP request ID",
      );
      expect(() => runtime.test(request())).toThrow("MCP test receipt limit reached");
      expect(inputs).toHaveLength(4095);

      // Past the expiry the failed outcome is gone, so the same request tests again.
      elapsed += 1;
      expect(await runtime.test(failed)).toEqual({ connection: "connected", tools: 1 });
      expect(await runtime.test(request())).toEqual({ connection: "connected", tools: 1 });
      expect(inputs).toHaveLength(4097);
    });
    it("keeps an unfinished action or test receipt past the expiry", async () => {
      const generation = randomUUID();
      let failValidation: (error: Error) => void = () => {};
      const validate = vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            failValidation = reject;
          }),
      );
      const actionId = randomUUID();
      const action = () =>
        runtime.connectionAction(
          targetId,
          generation,
          "reconnect",
          ["fixture"],
          actionId,
          validate,
        );
      const firstAction = action();

      const request = {
        targetId,
        serverId: "fixture",
        revision,
        definition,
        cwd: directory,
        page: "page",
        requestId: randomUUID(),
      };
      const connect = ports.connect;
      let failConnection: (error: Error) => void = () => {};
      const connecting = vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            failConnection = reject;
          }),
      );
      ports.connect = connecting;
      const firstTest = runtime.test(request);
      await vi.waitFor(() => expect(connecting).toHaveBeenCalledTimes(1));
      ports.connect = connect;

      // Far past the expiry, with other requests sweeping both maps, each repeat joins the first.
      elapsed += 10 * 300_000;
      await expect(
        runtime.connectionAction(targetId, generation, "reconnect", ["fixture"], randomUUID(), () =>
          Promise.reject(new Error("Synthetic validation failure")),
        ),
      ).rejects.toThrow("Synthetic validation failure");
      expect(await runtime.test({ ...request, requestId: randomUUID() })).toEqual({
        connection: "connected",
        tools: 1,
      });
      expect(action()).toBe(firstAction);
      expect(runtime.test(request)).toBe(firstTest);
      expect(validate).toHaveBeenCalledTimes(1);
      expect(connecting).toHaveBeenCalledTimes(1);

      failValidation(new Error("Synthetic late failure"));
      await expect(firstAction).rejects.toThrow("Synthetic late failure");
      failConnection(new Error("Synthetic connection failure"));
      expect(await firstTest).toMatchObject({ connection: "failed" });
    });
  });
});

it.each(["upstream", "adapter"] as const)(
  "does not revive a connector disconnected during %s setup",
  async (stage) => {
    const directory = await mkdtemp(join(tmpdir(), "code60-mcp-setup-revoke-"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const close = vi.fn(async () => {});
    const revoke = vi.fn(async () => {});
    const expose = vi.fn(async () => {
      if (stage === "adapter") await gate;
      return { descriptor: { name: "fixture", command: "/fixed", args: [], env: [] }, revoke };
    });
    const connect = vi.fn(async () => {
      if (stage === "upstream") await gate;
      return { tools: [], call: async () => ({}), close };
    });
    const runtime = new McpRuntime(join(directory, "runtime"), { connect, expose }, () => {}, {});
    try {
      const pending = runtime.factory(
        async () => snapshot(),
        () => {},
      )({
        runId: randomUUID(),
        provider: "fixture",
        cwd: "/actual",
        controls: { idle: () => true, canRestore: () => true, reconnect: async () => {} },
      });
      await vi.waitFor(() =>
        expect(stage === "upstream" ? connect : expose).toHaveBeenCalledOnce(),
      );
      const generation = runtime.status(targetId)[0]!.sessionGeneration;
      await runtime.connectionAction(
        targetId,
        generation,
        "disconnect",
        ["fixture"],
        randomUUID(),
        async () => {},
      );
      release();
      expect((await pending).servers).toEqual([]);
      expect(close).toHaveBeenCalledOnce();
      if (stage === "adapter") expect(revoke).toHaveBeenCalledOnce();
      else expect(expose).not.toHaveBeenCalled();
    } finally {
      release();
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
