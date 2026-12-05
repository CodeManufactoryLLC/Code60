import { afterEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import type { OrchestrationChat, RelayHistoryPage, RelayHistoryRead } from "../src/bridge/index.js";
import { useRelayScrollback } from "../src/renderer/relay-scrollback.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
afterEach(() => harness().unmount());

const chat = (generation = 1) =>
  ({
    kind: "relay",
    conversationId: "00000000-0000-4000-8000-000000000001",
    generation,
  }) as OrchestrationChat;
const message = (id: string) => ({
  id,
  role: "human" as const,
  at: "2026-12-05T09:00:00Z",
  text: id,
});

it("reads the newest saved page when shown, then older pages on request, dropping stale answers", async () => {
  const requests: RelayHistoryRead[] = [];
  const answers: ((page: RelayHistoryPage) => void)[] = [];
  const api = {
    readRelayHistory: (request: RelayHistoryRead) => {
      requests.push(request);
      return new Promise<RelayHistoryPage>((resolve) => answers.push(resolve));
    },
  };
  let current = chat();
  let active = false;
  const render = () => harness().render(() => useRelayScrollback(api, current, active));

  expect(render().state.messages).toEqual([]);
  expect(requests).toEqual([]);
  active = true;
  render();
  expect(render().state.loading).toBe(true);
  expect(requests).toEqual([{ conversationId: current.conversationId, before: null }]);
  // A second request waits for the first.
  render().loadOlder();
  expect(requests).toHaveLength(1);

  answers[0]?.({ messages: [message("b")], cursor: "older", incomplete: false, damaged: false });
  await vi.waitFor(() => expect(render().state.messages).toEqual([message("b")]));
  render().loadOlder();
  expect(requests[1]).toEqual({ conversationId: current.conversationId, before: "older" });
  answers[1]?.({ messages: [message("a")], cursor: null, incomplete: false, damaged: false });
  await vi.waitFor(() =>
    expect(render().state.messages.map((item) => item.id)).toEqual(["a", "b"]),
  );
  render().loadOlder();
  expect(requests).toHaveLength(2);

  // A new connection starts over, and an answer for the old one is ignored.
  current = chat(2);
  expect(render().state.messages).toEqual([]);
  render();
  expect(requests).toHaveLength(3);
  current = chat(3);
  render();
  answers[2]?.({ messages: [message("stale")], cursor: null, incomplete: false, damaged: false });
  await Promise.resolve();
  await Promise.resolve();
  expect(render().state.messages).toEqual([]);
});

it("shows a failed read and retries only when asked", async () => {
  let fail = true;
  const api = {
    readRelayHistory: vi.fn(async () => {
      if (fail) throw new Error("Relay history is unavailable");
      return { messages: [message("a")], cursor: null, incomplete: false, damaged: false };
    }),
  };
  const render = () => harness().render(() => useRelayScrollback(api, chat(), true));
  render();
  await vi.waitFor(() => expect(render().state.error).toBe("Relay history is unavailable."));
  render();
  expect(api.readRelayHistory).toHaveBeenCalledTimes(1);
  fail = false;
  render().loadOlder();
  await vi.waitFor(() => expect(render().state.messages).toEqual([message("a")]));
  expect(render().state.error).toBe("");
});
