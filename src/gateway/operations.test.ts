import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  type OperationContext,
  type OperationHandlers,
  operationNames,
  SERVER_OPERATIONS,
} from "../bridge/index.js";
import { applicationOperations, bindOperations } from "./operations.js";

interface Call {
  path: string;
  args: unknown[];
}

/**
 * A stand-in for any backend owner: every property is another recorder and every call is
 * recorded and returns a recorder, so a handler runs its whole delegation path.
 */
function recorder(calls: Call[], path: string): unknown {
  const children = new Map<string, unknown>();
  return new Proxy(() => {}, {
    get(_target, key) {
      if (typeof key === "symbol" || key === "then") return undefined;
      if (!children.has(key)) children.set(key, recorder(calls, `${path}.${key}`));
      return children.get(key);
    },
    apply(_target, _self, args) {
      calls.push({ path, args });
      return recorder(calls, `${path}()`);
    },
  });
}

function handlers(overrides: { workflows?: unknown } = {}) {
  const calls: Call[] = [];
  const owner = (name: string) => recorder(calls, name);
  const result = applicationOperations(
    ...([
      owner("controller"),
      owner("logs"),
      owner("automations"),
      owner("interactions"),
      owner("emit"),
      overrides.workflows ?? owner("workflows"),
      owner("healthCheck"),
      owner("usage"),
      owner("alerts"),
      owner("heartbeat"),
      owner("missionControl"),
      {},
      undefined,
      owner("debugger"),
    ] as unknown as Parameters<typeof applicationOperations>),
  );
  return {
    handlers: result as Record<string, (argument: unknown, context: unknown) => unknown>,
    calls,
  };
}

const context: OperationContext = { remote: false, assertPage: () => {} };

describe("application operation handlers", () => {
  it("reports a workflow's missing folder in plain words, without its path", async () => {
    const missing = Object.assign(
      new Error("ENOENT: no such file or directory, realpath '/Users/someone/worktree'"),
      { code: "ENOENT", errno: -2, syscall: "realpath" },
    );
    const workflows = { request: vi.fn(async () => Promise.reject(missing)) };
    const { handlers: all } = handlers({ workflows });
    await expect(all.workflow?.({ action: "events" }, context)).rejects.toThrow(
      /^A folder or file this workflow uses is missing\.$/,
    );
    const own = new Error("Unknown workflow.");
    workflows.request.mockRejectedValueOnce(own);
    await expect(all.workflow?.({ action: "read" }, context)).rejects.toBe(own);
  });

  it("implements every operation the gateway server does not own", () => {
    const serverOwned: readonly string[] = SERVER_OPERATIONS;
    expect(Object.keys(handlers().handlers).sort()).toEqual(
      operationNames.filter((name) => !serverOwned.includes(name)).sort(),
    );
  });

  it("delegates every operation to a backend owner", async () => {
    const { handlers: all, calls } = handlers();
    const silent: string[] = [];
    for (const [name, handler] of Object.entries(all)) {
      const before = calls.length;
      // Recorded owners return opaque values, so a handler may throw after delegating.
      await Promise.resolve()
        .then(() => handler({}, context))
        .catch(() => {});
      if (calls.length === before) silent.push(name);
    }
    expect(silent).toEqual([]);
  });

  it("passes parsed arguments straight to the owning facade or service", async () => {
    const { handlers: all, calls } = handlers();
    const target = { scope: "user", targetId: "u" };
    await all["mcp-read"]?.(target, context);
    await all["terminal-write"]?.({ id: "t", data: "x" }, context);
    await all["memory-detail"]?.({ id: "m1" }, context);
    await all["configuration-delete"]?.({ request: "c1", databaseEpoch: 4 }, context);
    const task = { projectId: randomUUID(), databaseEpoch: 4 };
    const call = { plugin: "tasks", method: "list", input: task } as const;
    await all["plugin-call"]?.(call, context);
    const enabled = { plugin: "tasks", enabled: false } as const;
    await all["plugin-enabled"]?.(enabled, context);
    expect(calls).toEqual(
      expect.arrayContaining([
        { path: "controller.mcpOperations.read", args: [target] },
        { path: "controller.terminals.write", args: [{ id: "t", data: "x" }] },
        { path: "controller.memory.detail", args: ["m1"] },
        { path: "controller.library.deleteConfiguration", args: ["c1", 4] },
        { path: "controller.plugins.call", args: [call] },
        { path: "controller.plugins.setEnabled", args: [enabled] },
      ]),
    );
  });

  it("stops before effects when a confirmation or picker is declined", async () => {
    const calls: Call[] = [];
    const declined = {
      confirm: async () => false,
      pick: async () => null,
      pickFolder: async () => null,
      page: () => "page",
      currentOwner: () => "owner",
      rememberFolderParent: () => {},
    };
    const all = applicationOperations(
      ...([
        recorder(calls, "controller"),
        recorder(calls, "logs"),
        {},
        declined,
        () => {},
        {},
        undefined,
        recorder(calls, "usage"),
      ] as unknown as Parameters<typeof applicationOperations>),
    );
    await expect(all["usage-clear"]({ confirm: true }, context)).resolves.toEqual({
      cleared: false,
      deleted: 0,
    });
    await expect(all["logs-clear"]({ confirm: true }, context)).resolves.toBe(false);
    await expect(all["codebase-index-add"](undefined, context)).resolves.toEqual({ added: false });
    await expect(all["codebase-index-remove"]({ repoKey: "k" }, context)).resolves.toEqual({
      removed: false,
    });
    await expect(all["stop-all"](undefined, context)).resolves.toBeUndefined();
    expect(calls.map((call) => call.path)).not.toEqual(
      expect.arrayContaining(["usage.clear", "logs.clear", "controller.stopAll"]),
    );
    expect(() => all["health-check"]({ action: "snapshot" }, context)).toThrow(
      "Health Check service is unavailable.",
    );
  });
});

describe("bindOperations", () => {
  function bound() {
    const received: Array<{ name: string; argument: unknown; context: OperationContext }> = [];
    const fakes = Object.fromEntries(
      operationNames.map((name) => [
        name,
        (argument: unknown, handlerContext: OperationContext) => {
          received.push({ name, argument, context: handlerContext });
          return name;
        },
      ]),
    ) as unknown as OperationHandlers;
    return { operations: bindOperations(fakes), received };
  }

  it("binds exactly the table's operations", () => {
    expect([...bound().operations.keys()].sort()).toEqual([...operationNames].sort());
  });

  it("parses before the handler runs and passes the request context through", () => {
    const { operations, received } = bound();
    expect(() => operations.get("mcp-targets")?.({}, context)).toThrow(
      "Invalid MCP management request.",
    );
    expect(received).toEqual([]);
    expect(operations.get("folder")?.({ databaseEpoch: 2 }, context)).toBe("folder");
    expect(received).toEqual([
      { name: "folder", argument: { request: undefined, databaseEpoch: 2 }, context },
    ]);
  });
});

describe("operation handler typing", () => {
  it("is checked against the operation table", () => {
    const typed: Pick<OperationHandlers, "diff-cancel"> = { "diff-cancel": vi.fn() };
    expect(typed).toBeDefined();
  });
});
