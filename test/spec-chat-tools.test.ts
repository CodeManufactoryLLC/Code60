import { describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "../src/application/host-chat-tools.js";

/**
 * The project chat's spec tools with one shared action queue, as in ApplicationHost: the chat's
 * exclusive section and the plugin's database write both take it, and it is not reentrant.
 */
function harness(directory: string | null = "/repo") {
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
    exclusive(async () => ({ saved: scope })),
  );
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
  } as unknown as HostChatToolsPorts;
  const tools = new HostChatTools(ports);
  const session = {} as ChatSession;
  return {
    specTool,
    heldOnEntry,
    call: (name: string, args: unknown) => tools.callChatTool(name, args, session),
  };
}

describe("spec tools in a project chat", () => {
  it("writes through the database queue without already holding it", async () => {
    const { call, specTool, heldOnEntry } = harness();
    await expect(
      call("code60_create_spec", { title: "Add", intent: "Add notes." }),
    ).resolves.toEqual({ saved: { project: "/repo", epoch: 7 } });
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
});
