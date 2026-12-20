import { describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "../src/application/host-chat-tools.js";
import {
  isProjectTool,
  isRelaySpecChatTool,
  MCP_TOOL_DEFINITIONS,
  mcpToolsForRole,
} from "../src/contracts/index.js";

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
  const send = vi.fn(async (..._call: unknown[]) => ({ messageId: MESSAGE }));
  const reply = vi.fn(async (..._call: unknown[]) => ({ answers: MESSAGE }));
  const openRequests = vi.fn((specId: string) =>
    specId === CREATED ? [{ messageId: MESSAGE, kind: "request", ageSeconds: 12 }] : [],
  );
  const list = vi.fn((open?: (specId: string) => unknown[]) => ({
    chats: [CREATED, OTHER].map((specId) => ({ specId, open: open?.(specId) })),
  }));
  const proposeAmendment = vi.fn(async () => ({ pending: true }));
  const ports = {
    proposeAmendment,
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
    specChats: () => ({ list }),
    agentMessages: () => ({ send, reply, openRequests }),
  } as unknown as HostChatToolsPorts;
  const tools = new HostChatTools(ports);
  const session = { spec } as ChatSession;
  return {
    specTool,
    proposeAmendment,
    factoryTool,
    persistChatSoon,
    changed,
    send,
    reply,
    list,
    session,
    heldOnEntry,
    tools,
    call: (name: string, args: unknown) => tools.callChatTool(name, args, session),
  };
}

const CREATED = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10";
const OTHER = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a11";
const MESSAGE = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a12";
const update = (specId: string) => ({ specId, revision: 2, intent: "Add notes to runs." });

describe("spec tools in a project chat", () => {
  it("only allows the Work Owner to propose its own saved draft, with no approval argument", async () => {
    const name = "code60_propose_amendment";
    const { call, proposeAmendment } = harness("/repo", { id: CREATED });
    for (const role of ["assistant", "relay"] as const)
      expect(mcpToolsForRole(role).map((t) => t.name)).not.toContain(name);
    await expect(harness().call(name, { revision: 5 })).rejects.toThrow(/Work Owner/);
    await expect(call(name, { revision: 5, specId: OTHER })).rejects.toThrow();
    await expect(call(name, { revision: 5, choice: "approved" })).rejects.toThrow();
    await expect(call(name, { revision: 5 })).resolves.toEqual({ pending: true });
    expect(proposeAmendment).toHaveBeenCalledExactlyOnceWith("/repo", 7, CREATED, 5);
  });

  it("writes through the database queue without already holding it", async () => {
    const { call, specTool, heldOnEntry } = harness();
    await expect(
      call("code60_create_spec", { title: "Add", intent: "Add notes." }),
    ).resolves.toMatchObject({ saved: { project: "/repo", epoch: 7 } });
    expect(specTool).toHaveBeenCalledWith(
      "code60_create_spec",
      { title: "Add", intent: "Add notes." },
      expect.objectContaining({ project: "/repo", epoch: 7, author: "Project chat" }),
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
      expect.objectContaining({ project: "/repo", epoch: 7, author: "relay" }),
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

describe("messages between agents", () => {
  const request = { address: `spec:${CREATED}`, kind: "request", text: "Write the Design step." };
  const parsed = { ...request, address: { type: "spec", specId: CREATED } };

  it("sends as the caller Code60 names: Relay, a Custom Assistant, or the chat with its spec", async () => {
    const { tools, send } = harness("/repo");
    await tools.callProjectTool("code60_send", request, undefined, "relay");
    expect(send).toHaveBeenLastCalledWith({ type: "relay" }, "/repo", parsed);
    // A caller the Relay service did not name as the built-in Relay is never taken for it.
    await tools.callProjectTool("code60_send", request, undefined, "assistant:helper");
    expect(send).toHaveBeenLastCalledWith({ type: "assistant" }, "/repo", parsed);

    const owner = harness("/repo", { id: OTHER });
    await owner.call("code60_send", { address: "relay", kind: "notice", text: "Done." });
    expect(owner.send).toHaveBeenLastCalledWith({ type: "chat", specId: OTHER }, "/repo", {
      address: { type: "relay" },
      kind: "notice",
      text: "Done.",
    });
    const plain = harness("/repo");
    await plain.call("code60_send", request);
    expect(plain.send).toHaveBeenLastCalledWith(
      { type: "chat", specId: undefined },
      "/repo",
      parsed,
    );
  });

  it("replies as the caller Code60 names, and takes no sender from the arguments", async () => {
    const answer = { messageId: MESSAGE, text: "The Design step is written." };
    const owner = harness("/repo", { id: CREATED });
    await owner.call("code60_reply", answer);
    expect(owner.reply).toHaveBeenLastCalledWith({ type: "chat", specId: CREATED }, answer);
    await owner.tools.callProjectTool("code60_reply", answer, undefined, "relay");
    expect(owner.reply).toHaveBeenLastCalledWith({ type: "relay" }, answer);
    await expect(owner.call("code60_reply", { ...answer, from: "relay" })).rejects.toThrow(
      "Invalid message",
    );
    await expect(
      owner.call("code60_send", { ...request, specId: OTHER, from: "relay" }),
    ).rejects.toThrow("Invalid message");
    expect(owner.send).not.toHaveBeenCalled();
    expect(owner.reply).toHaveBeenCalledTimes(2);
  });

  it("asks for a project before any message", async () => {
    const { tools, call, send } = harness(null);
    await expect(call("code60_send", request)).rejects.toThrow(
      "Open a project before messaging another conversation",
    );
    await expect(tools.callProjectTool("code60_send", request, undefined, "relay")).rejects.toThrow(
      "Open a project before messaging another conversation",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("lists Work Owners for Relay with the requests each has not replied to, and for no project chat", async () => {
    const { tools, call, list } = harness("/repo");
    await expect(
      tools.callProjectTool("code60_list_spec_chats", {}, undefined, "relay"),
    ).resolves.toEqual({
      chats: [
        { specId: CREATED, open: [{ messageId: MESSAGE, kind: "request", ageSeconds: 12 }] },
        { specId: OTHER, open: [] },
      ],
    });
    await expect(call("code60_list_spec_chats", {})).rejects.toThrow("Only Relay runs the Factory");
    expect(list).toHaveBeenCalledOnce();
    await expect(
      tools.callProjectTool(
        "code60_message_spec_chat",
        { specId: CREATED, text: "Hi" },
        undefined,
        "relay",
      ),
    ).rejects.toThrow("is not a project tool");
  });
});

describe("the removed Relay message tool (REQ-6.1)", () => {
  const removed = "code60_message_spec_chat";

  it("is offered to no role and is no tool at all", () => {
    for (const role of ["relay", "assistant", "project"] as const)
      expect(mcpToolsForRole(role).map((tool) => tool.name)).not.toContain(removed);
    expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name)).not.toContain(removed);
    expect(isRelaySpecChatTool(removed)).toBe(false);
    expect(isProjectTool(removed)).toBe(false);
  });

  it("leaves every role code60_send and code60_reply, and Relay alone the list", () => {
    for (const role of ["relay", "assistant", "project"] as const) {
      const names = mcpToolsForRole(role).map((tool) => tool.name);
      expect(names).toEqual(expect.arrayContaining(["code60_send", "code60_reply"]));
      expect(names.includes("code60_list_spec_chats")).toBe(role === "relay");
    }
  });
});
