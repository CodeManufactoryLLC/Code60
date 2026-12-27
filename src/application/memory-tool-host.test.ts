import { describe, expect, it, vi } from "vitest";
import type { ChatSession } from "./conversation-coordinator.js";
import type { MemoryService } from "./memory-service.js";
import { chatMemoryTools } from "./memory-tool-host.js";

describe("a project chat's memory tools", () => {
  function tools() {
    const toolScope = vi.fn(async (key: string) => ({ cid: key, targets: [] }));
    const searchMemories = vi.fn(async () => ({ records: [] }));
    const memory = {
      settings: { enabled: true },
      toolScope,
      searchMemories,
    } as unknown as MemoryService;
    const assertCurrent = vi.fn();
    const dialogs = { confirm: vi.fn(async () => true) };
    const call = chatMemoryTools(() => ({ memory, dialogs }), assertCurrent);
    return { call, toolScope, searchMemories, assertCurrent };
  }
  const session = (chatDirectory?: string) =>
    ({ chatDirectory, checkpoints: { revision: 2 } }) as unknown as ChatSession;

  it("scopes every call to that chat's own memory conversation", async () => {
    const { call, toolScope, assertCurrent } = tools();
    const chat = session("/data/chats/20260101-000000-abcdef");
    expect(await call("code60_search_memories", { query: "export" }, chat)).toEqual({
      enabled: true,
      records: [],
    });
    expect(assertCurrent).toHaveBeenCalledWith(chat);
    const [key] = toolScope.mock.calls[0] ?? [];
    expect(key).toMatch(/^project:/);
    // Another chat gets another conversation.
    await call("code60_search_memories", { query: "export" }, session("/data/chats/other"));
    expect(toolScope.mock.calls[1]?.[0]).not.toBe(key);
  });

  it("refuses a chat that has no folder yet, after checking it is the current one", () => {
    const { call, toolScope, assertCurrent } = tools();
    expect(() => call("code60_search_memories", { query: "export" }, session())).toThrow(
      "This chat's memory is unavailable.",
    );
    expect(assertCurrent).toHaveBeenCalledOnce();
    expect(toolScope).not.toHaveBeenCalled();
  });
});
