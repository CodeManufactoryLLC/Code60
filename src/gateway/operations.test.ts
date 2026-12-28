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

function handlers() {
  const calls: Call[] = [];
  const owner = (name: string) => recorder(calls, name);
  const result = applicationOperations(
    ...([
      owner("controller"),
      owner("logs"),
      owner("automations"),
      owner("interactions"),
      owner("emit"),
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
    await all["command-delete"]?.({ request: { id: "c1" }, databaseEpoch: 4 }, context);
    const project = { projectId: randomUUID(), databaseEpoch: 4 };
    const call = { plugin: "campaigns", method: "list", input: project } as const;
    await all["plugin-call"]?.(call, context);
    expect(calls).toEqual(
      expect.arrayContaining([
        { path: "controller.mcpOperations.read", args: [target] },
        { path: "controller.terminals.write", args: [{ id: "t", data: "x" }] },
        { path: "controller.memory.detail", args: ["m1"] },
        { path: "controller.library.deleteCommand", args: [{ id: "c1" }, 4] },
        { path: "controller.plugins.call", args: [call] },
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

describe("archive-restore and archive-delete (#1112)", () => {
  it("check the database epoch of a chat or campaign before the archive is reached", async () => {
    const calls: string[] = [];
    const controller = {
      assertDatabaseRequest: (epoch: number | undefined) => {
        calls.push(`assert ${epoch}`);
        if (epoch !== 4) throw new Error("The database instance changed.");
      },
      archive: {
        restore: async () => calls.push("restore"),
        delete: async () => calls.push("delete"),
      },
    };
    const all = applicationOperations(
      ...([controller, {}, {}, {}, () => {}] as unknown as Parameters<
        typeof applicationOperations
      >),
    );
    const item = { kind: "campaign" as const, id: "c1", projectId: randomUUID() };
    expect(() => all["archive-delete"]({ ...item, databaseEpoch: 3 }, context)).toThrow(
      "The database instance changed.",
    );
    expect(() =>
      all["archive-restore"]({ ...item, kind: "chat" as const, withCampaign: false }, context),
    ).toThrow("The database instance changed.");
    expect(calls).toEqual(["assert 3", "assert undefined"]);
    await all["archive-delete"]({ ...item, databaseEpoch: 4 }, context);
    await all["archive-restore"]({ ...item, databaseEpoch: 4, withCampaign: false }, context);
    // An assistant needs no database; the archive checks one when its campaign comes too.
    const assistant = { kind: "assistant" as const, id: "a1", projectId: null };
    await all["archive-delete"](assistant, context);
    await all["archive-restore"]({ ...assistant, withCampaign: false }, context);
    expect(calls.slice(2)).toEqual([
      "assert 4",
      "delete",
      "assert 4",
      "restore",
      "delete",
      "restore",
    ]);
    // A side chat is kept where assistants are, so it is asked for as one is.
    const side = { kind: "side-chat" as const, id: "s1", projectId: null };
    await all["archive-delete"](side, context);
    await all["archive-restore"]({ ...side, withCampaign: false }, context);
    expect(calls.slice(8)).toEqual(["delete", "restore"]);
  });
});

describe("logs-query", () => {
  function logsHandlers(
    openProjects: { id: string; path: string }[],
    storedProjects: { id: string; path: string }[] = [],
  ) {
    const query = vi.fn((value: unknown) => value);
    // Loaded projects here have no stored ID: each is an unsaved entry under its runtime ID.
    const knownProjects = [
      ...storedProjects.map((project) => ({ ...project, openedAt: "" })),
      ...openProjects.map((project) => ({
        ...project,
        instanceId: project.id,
        unsaved: true,
        openedAt: "",
        loaded: { active: false, chatIds: [], workerIds: [] },
      })),
    ];
    const all = applicationOperations(
      ...([
        { snapshot: () => ({ directory: "/shown", knownProjects }) },
        { query },
      ] as unknown as Parameters<typeof applicationOperations>),
    );
    return { all, query };
  }
  const base = {
    limit: 100,
    search: "",
    conditions: [],
    match: "all" as const,
    columnConditions: [],
  };

  it("reads the project a current-scope query names, never the one shown", async () => {
    const id = randomUUID();
    const { all, query } = logsHandlers([{ id, path: "/named" }]);
    await all["logs-query"]({ ...base, scope: "current", project: id }, context);
    const shown = logsHandlers([{ id, path: "/shown" }]);
    await shown.all["logs-query"]({ ...base, scope: "current", project: id }, context);
    const named = query.mock.calls[0]?.[0] as { projectId: string; project?: string };
    const other = shown.query.mock.calls[0]?.[0] as { projectId: string };
    expect(named.projectId).toMatch(/^[a-f0-9]{16}$/);
    expect(named.projectId).not.toBe(other.projectId);
    expect(named).not.toHaveProperty("project");
  });

  it("reads a known project by its stored ID, loaded or not", async () => {
    const stored = randomUUID();
    const byStored = logsHandlers([], [{ id: stored, path: "/named" }]);
    await byStored.all["logs-query"]({ ...base, scope: "current", project: stored }, context);
    const named = byStored.query.mock.calls[0]?.[0] as { projectId: string };
    expect(named.projectId).toMatch(/^[a-f0-9]{16}$/);
    const instance = randomUUID();
    const open = logsHandlers([{ id: instance, path: "/named" }]);
    await open.all["logs-query"]({ ...base, scope: "current", project: instance }, context);
    // The same folder, named either way, reads the same records.
    expect(open.query.mock.calls[0]?.[0]).toMatchObject({ projectId: named.projectId });
  });

  it("reads only app records without a project and refuses a closed one", async () => {
    const { all, query } = logsHandlers([]);
    await all["logs-query"]({ ...base, scope: "current" }, context);
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ projectId: "0000000000000000" }));
    expect(() =>
      all["logs-query"]({ ...base, scope: "current", project: randomUUID() }, context),
    ).toThrow(/no longer open/);
    await all["logs-query"]({ ...base, scope: "all" }, context);
    expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ scope: "all" }));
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
