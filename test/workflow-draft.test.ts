import { expect, it, vi } from "vitest";
import { draftWorkflow } from "../src/core/index.js";
import { FakeAgents } from "./fakes.js";

const spec = { name: "fake", command: ["fake"] as [string], cwd: "/private-workflow" };
it("generates a validated clarification without tools or execution authority", async () => {
  let permission: Promise<unknown> | undefined;
  const agents = new FakeAgents((_, session) => {
    permission = session.requestPermission({ toolCallId: "edit", title: "Edit", kind: "edit" });
    session.update({ type: "thought", text: "not draft content" });
    session.update({
      type: "message",
      text: JSON.stringify({ message: "What should be verified?" }),
    });
    return "end_turn";
  });
  expect(await draftWorkflow(agents, spec, "{}", new AbortController().signal)).toEqual({
    message: "What should be verified?",
  });
  expect(await permission).toBe("deny");
  expect(agents.specs[0]?.mcpServers).toEqual([]);
  expect(agents.sessions[0]?.stops).toEqual([1000]);
});
it.each(["bad-json", "authority", "incomplete", "oversized", "empty"])(
  "rejects %s output and stops the helper",
  async (mode) => {
    const agents = new FakeAgents((_, session) => {
      session.update({
        type: "message",
        text:
          mode === "oversized"
            ? "x".repeat(160_001)
            : mode === "bad-json"
              ? "Oops"
              : mode === "empty"
                ? ""
                : JSON.stringify({
                    message: "Draft",
                    ...(mode === "authority" ? { autoApprove: true } : {}),
                  }),
      });
      return mode === "incomplete" ? "refusal" : "end_turn";
    });
    await expect(draftWorkflow(agents, spec, "{}", new AbortController().signal)).rejects.toThrow();
    expect(agents.sessions[0]?.stops).toEqual([1000]);
  },
);
it("asks once more when a reply is not JSON, and uses the second reply", async () => {
  const replies = ['{"message": "Which file?', JSON.stringify({ message: "Which file?" })];
  const agents = new FakeAgents((_, session) => {
    session.update({ type: "message", text: replies.shift() ?? "" });
    return "end_turn";
  });
  expect(await draftWorkflow(agents, spec, "{}", new AbortController().signal)).toEqual({
    message: "Which file?",
  });
  expect(agents.sessions.map(({ stops }) => stops)).toEqual([[1000], [1000]]);
});
it("fails after a second reply that is not JSON either", async () => {
  const agents = new FakeAgents((_, session) => {
    session.update({ type: "message", text: '{"message": "Cut short' });
    return "end_turn";
  });
  await expect(draftWorkflow(agents, spec, "{}", new AbortController().signal)).rejects.toThrow(
    "invalid workflow draft",
  );
  expect(agents.sessions).toHaveLength(2);
});
it("does not ask again when a reply parses but breaks the reply schema", async () => {
  const agents = new FakeAgents((_, session) => {
    session.update({
      type: "message",
      text: JSON.stringify({ message: "Draft", autoApprove: true }),
    });
    return "end_turn";
  });
  await expect(draftWorkflow(agents, spec, "{}", new AbortController().signal)).rejects.toThrow(
    "invalid workflow draft",
  );
  expect(agents.sessions).toHaveLength(1);
});
it.each(["cancel", "exit"])("settles hanging generation on %s", async (mode) => {
  const agents = new FakeAgents(() => "hang");
  const abort = new AbortController();
  const pending = draftWorkflow(agents, spec, "{}", abort.signal);
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(agents.sessions).toHaveLength(1));
  if (mode === "cancel") abort.abort();
  else agents.sessions[0]?.crash();
  await rejected;
  expect(agents.sessions[0]?.stops).toEqual([1000]);
});
it("bounds context before starting the provider", async () => {
  const agents = new FakeAgents();
  await expect(
    draftWorkflow(agents, spec, "x".repeat(160_001), new AbortController().signal),
  ).rejects.toThrow("context");
  expect(agents.specs).toEqual([]);
});
it("may search the chosen repository's code, and nothing else", async () => {
  const answers: unknown[] = [];
  const agents = new FakeAgents((_, session) => {
    answers.push(
      session.requestPermission({
        toolCallId: "search",
        title: "Search",
        kind: "other",
        mcp: { server: "code60-codebase", tool: "code60_search_codebase" },
      }),
      session.requestPermission({ toolCallId: "edit", title: "Edit", kind: "edit" }),
    );
    session.update({ type: "message", text: JSON.stringify({ message: "Which module?" }) });
    return "end_turn";
  });
  const server = { name: "code60-codebase", command: "search", args: [], env: [] };
  const close = vi.fn(async () => {});
  const search = async () => ({ servers: [server], beginTurn() {}, endTurn() {}, close });
  expect(await draftWorkflow(agents, spec, "{}", new AbortController().signal, search)).toEqual({
    message: "Which module?",
  });
  expect(await Promise.all(answers)).toEqual(["allow", "deny"]);
  expect(agents.specs[0]?.mcpServers).toEqual([server]);
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
});
