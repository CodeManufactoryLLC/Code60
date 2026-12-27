import { describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "../src/application/host-chat-tools.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const MERGE = { number: 4, method: "squash", head: HEAD };

/**
 * The project chat's GitHub change tools with only the parts they use: the chat's run, the
 * settings switch, and a service whose `approve` call is the one under test.
 */
function harness(options: { auto?: boolean; status?: string; stopping?: boolean } = {}) {
  const asks: { runId: string; request: Record<string, unknown>; signal: AbortSignal }[] = [];
  let answer: "allow" | "deny" = "allow";
  const chat = {
    runs: () => [
      { id: "r1", status: options.status ?? "running", stopping: options.stopping ?? false },
    ],
    askUser: async (runId: string, request: Record<string, unknown>, signal: AbortSignal) => {
      asks.push({ runId, request, signal });
      return answer;
    },
  };
  const sent: unknown[] = [];
  const githubService = {
    agentWrite: vi.fn(
      async (
        directory: string | null,
        write: unknown,
        approve: (title: string) => Promise<boolean | "unanswered">,
      ) => {
        const answered = await approve("GitHub: merge pull request #4 in acme/widgets");
        if (answered === "unanswered") throw new Error("Nobody was asked. Nothing was sent.");
        if (!answered)
          throw new Error("The user did not allow this GitHub change. Nothing was sent.");
        sent.push({ directory, write });
        return { repository: "acme/widgets", done: true };
      },
    ),
  };
  const ports = {
    projects: {
      current: {
        state: { conversations: { assertCurrent() {} }, workspace: { dir: "/repo" } },
      },
    },
    githubService,
    orchestration: () => ({
      provider: "claude",
      allowAll: true,
      githubAutoApproval: options.auto ?? false,
      connection: "idle",
      error: null,
    }),
  } as unknown as HostChatToolsPorts;
  const tools = new HostChatTools(ports);
  const session = { chat } as unknown as ChatSession;
  return {
    asks,
    sent,
    githubService,
    deny: () => {
      answer = "deny";
    },
    call: (name: string, args: unknown, signal?: AbortSignal) =>
      tools.callChatTool(name, args, session, signal),
  };
}

describe("GitHub change tools in a project chat", () => {
  it("has Code60 ask the user in the chat before each change, even with auto-approval on", async () => {
    const { asks, sent, call } = harness();
    const signal = new AbortController().signal;
    expect(await call("code60_github_merge", MERGE, signal)).toEqual({
      repository: "acme/widgets",
      done: true,
    });
    expect(asks).toEqual([
      {
        runId: "r1",
        request: {
          toolCallId: expect.stringMatching(/^code60-github-/),
          title: "GitHub: merge pull request #4 in acme/widgets",
          kind: "other",
        },
        signal,
      },
    ]);
    expect(sent).toEqual([{ directory: "/repo", write: { action: "merge", ...MERGE } }]);
  });

  it("sends nothing when the user denies the change", async () => {
    const { sent, call, deny } = harness();
    deny();
    await expect(call("code60_github_merge", MERGE)).rejects.toThrow("did not allow");
    expect(sent).toEqual([]);
  });

  it("skips the ask only when the separate GitHub switch is on", async () => {
    const { asks, sent, call } = harness({ auto: true });
    await call("code60_github_rerun_failed", { number: 4, head: HEAD });
    expect(asks).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing when the chat has no active request, and does not call it a refusal", async () => {
    for (const options of [{ status: "idle" }, { stopping: true }]) {
      const { asks, sent, call } = harness(options);
      // Nobody was asked, so nobody said no.
      await expect(call("code60_github_merge", MERGE)).rejects.toThrow("Nobody was asked");
      expect(asks).toEqual([]);
      expect(sent).toEqual([]);
    }
  });

  it("checks the arguments before anything else", async () => {
    const { githubService, call } = harness();
    await expect(call("code60_github_merge", { number: 4, method: "squash" })).rejects.toThrow();
    expect(githubService.agentWrite).not.toHaveBeenCalled();
  });
});
