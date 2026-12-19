import { describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "../src/application/host-chat-tools.js";

/**
 * The project chat's spec tools with one shared action queue, as in ApplicationHost: the chat's
 * exclusive section and the plugin's database write both take it, and it is not reentrant.
 */
function harness(directory: string | null = "/repo", spec?: { id?: string }) {
  let tail: Promise<unknown> = Promise.resolve();
  let held = false;
  const heldOnEntry: boolean[] = [];
  const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    // A caller that already holds the queue would wait on itself here forever.
    heldOnEntry.push(held);
    const run = tail.then(async () => {
      held = true;
      try {
        return await operation();
      } finally {
        held = false;
      }
    });
    tail = run.catch(() => undefined);
    return run;
  };
  const specTool = vi.fn((_name: string, _args: unknown, scope: unknown) =>
    exclusive(async () => ({ saved: scope, spec: { id: CREATED } })),
  );
  const factoryTool = vi.fn(async (_name: string, _args: unknown, scope: unknown) => ({ scope }));
  const persistChatSoon = vi.fn();
  const changed = vi.fn();
  const ports = {
    projects: {
      databaseEpoch: 7,
      current: {
        state: {
          conversations: { assertCurrent() {} },
          workspace: { dir: directory ?? undefined },
        },
      },
    },
    chatExclusive: (_session: ChatSession, operation: () => Promise<unknown>) =>
      exclusive(operation),
    specTool,
    factoryTool,
    persistChatSoon,
    changed,
  } as unknown as HostChatToolsPorts;
  const tools = new HostChatTools(ports);
  const session = { spec } as ChatSession;
  return {
    specTool,
    factoryTool,
    persistChatSoon,
    changed,
    session,
    heldOnEntry,
    tools,
    call: (name: string, args: unknown) => tools.callChatTool(name, args, session),
  };
}

const CREATED = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10";
const OTHER = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a11";
const update = (specId: string) => ({ specId, revision: 2, intent: "Add notes to runs." });

describe("spec tools in a project chat", () => {
  it("writes through the database queue without already holding it", async () => {
    const { call, specTool, heldOnEntry } = harness();
    await expect(
      call("code60_create_spec", { title: "Add", intent: "Add notes." }),
    ).resolves.toMatchObject({ saved: { project: "/repo", epoch: 7 } });
    expect(specTool).toHaveBeenCalledWith(
      "code60_create_spec",
      { title: "Add", intent: "Add notes." },
      { project: "/repo", epoch: 7 },
    );
    expect(heldOnEntry).toEqual([false]);
  });

  it("asks for a project before any spec work", async () => {
    const { call, specTool } = harness(null);
    await expect(call("code60_list_specs", {})).rejects.toThrow(
      "Open a project before working on a spec",
    );
    expect(specTool).not.toHaveBeenCalled();
  });

  it("ties a Work Owner started from New spec to the spec it creates", async () => {
    const { call, session, persistChatSoon, changed } = harness("/repo", {});
    await call("code60_create_spec", { title: "Add", intent: "Add notes." });
    expect(session.spec).toEqual({ id: CREATED });
    expect(persistChatSoon).toHaveBeenCalledWith(session);
    expect(changed).toHaveBeenCalled();
  });

  it("leaves an ordinary chat's specs untied", async () => {
    const { call, session, persistChatSoon } = harness();
    await call("code60_create_spec", { title: "Add", intent: "Add notes." });
    expect(session.spec).toBeUndefined();
    expect(persistChatSoon).not.toHaveBeenCalled();
  });

  it("lets a Work Owner create or change another spec, as the person asks", async () => {
    const { call, specTool } = harness("/repo", { id: CREATED });
    await call("code60_create_spec", { title: "Add", intent: "Add notes." });
    await call("code60_update_spec", update(OTHER));
    await call("code60_read_spec", { specId: OTHER });
    expect(specTool).toHaveBeenCalledTimes(3);
  });
});

describe("project tools Relay calls in a project", () => {
  it("runs a spec tool in the project scope, and refuses a tool that is not a project tool", async () => {
    const { tools, specTool } = harness("/repo");
    await tools.callProjectTool("code60_read_spec", { specId: CREATED }, undefined, "relay");
    expect(specTool).toHaveBeenCalledWith(
      "code60_read_spec",
      { specId: CREATED },
      { project: "/repo", epoch: 7 },
    );
    await expect(
      tools.callProjectTool("code60_set_schedule", {}, undefined, "relay"),
    ).rejects.toThrow("code60_set_schedule is not a project tool");
  });

  it("runs Relay's Factory tools in the project scope, and never a project chat's (SEC-2.4.7)", async () => {
    const { tools, factoryTool, call } = harness("/repo");
    await tools.callProjectTool("code60_factory_status", {}, undefined, "relay");
    expect(factoryTool).toHaveBeenCalledWith(
      "code60_factory_status",
      {},
      { project: "/repo", epoch: 7 },
    );
    await expect(call("code60_factory_control", { action: "pull_now" })).rejects.toThrow(
      "Only Relay runs the Factory",
    );
    expect(factoryTool).toHaveBeenCalledTimes(1);
    await expect(
      harness(null).tools.callProjectTool("code60_factory_status", {}, undefined, "relay"),
    ).rejects.toThrow("Open a project before working on its Factory");
  });

  it("routes incident tools to the attached incident desk, and says when there is none", async () => {
    const { tools, session } = harness("/repo");
    await expect(tools.callChatTool("code60_incident_list", {}, session)).rejects.toThrow(
      "Incident tools are unavailable",
    );
    const call = vi.fn(async () => ({ cases: [] }));
    tools.attachIncidents({ call });
    await expect(tools.callChatTool("code60_incident_list", {}, session)).resolves.toEqual({
      cases: [],
    });
    expect(call).toHaveBeenCalledWith("code60_incident_list", {});
  });
});
