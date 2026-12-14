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

import { signInRequiredMessage, type WorkflowRecord } from "../src/bridge/index.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { OpenPageContext } from "../src/renderer/open-page.js";
import { emptyWorkflowClock } from "../src/renderer/workflow-activity.js";
import { WorkflowPlayer } from "../src/renderer/workflow-player.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const context = OpenPageContext as unknown as { _currentValue: unknown };

afterEach(() => {
  harness().unmount();
  context._currentValue = undefined;
});

it("opens the Providers page from a workflow that failed for want of sign-in", () => {
  const openPage = vi.fn();
  context._currentValue = openPage;
  const record = {
    id: "workflow-1",
    name: "Release",
    repository: "/repo",
    worktree: "/repo-worktree",
    branch: "code60/release",
    baseline: "a".repeat(40),
    definition: { name: "Release", tasks: [] },
    state: "submitted",
    createdAt: "2026-11-27T12:00:00.000Z",
    snapshot: {
      status: "failed",
      reason: signInRequiredMessage("claude"),
      tasks: [],
      accepted: [],
      attempts: [],
    },
  } as unknown as WorkflowRecord;
  const tree = harness().render(() =>
    WorkflowPlayer({
      api: {} as never,
      record,
      providerLabel: "Claude",
      active: false,
      polling: false,
      connected: true,
      actionError: "",
      activity: { events: [], trimmed: false, clock: emptyWorkflowClock },
      busy: "",
      act: async () => true,
    }),
  );
  const notice = elements(tree).find((node) => node.type === ErrorNotice)?.props as {
    action: { label: string; onClick(): void };
  };
  expect(notice.action.label).toBe("Open Providers");
  notice.action.onClick();
  expect(openPage).toHaveBeenCalledWith("providers");
});

it("opens the Providers page from the question of a workflow paused for want of sign-in", () => {
  const openPage = vi.fn();
  context._currentValue = openPage;
  const question = {
    id: "550e8400-e29b-41d4-a716-446655440031",
    text: `${signInRequiredMessage("claude")} Answer or resume to try again, or stop the workflow.`,
  };
  const record = {
    id: "workflow-1",
    name: "Release",
    repository: "/repo",
    worktree: "/repo-worktree",
    branch: "code60/release",
    baseline: "a".repeat(40),
    definition: { name: "Release", tasks: [] },
    state: "submitted",
    createdAt: "2026-11-27T12:00:00.000Z",
    snapshot: {
      status: "paused",
      decision: question,
      decisions: [{ ...question, taskIndex: 0, kind: "question" }],
      tasks: [],
      accepted: [],
      attempts: [],
    },
  } as unknown as WorkflowRecord;
  const tree = harness().render(() =>
    WorkflowPlayer({
      api: {} as never,
      record,
      providerLabel: "Claude",
      active: true,
      polling: false,
      connected: true,
      actionError: "",
      activity: { events: [], trimmed: false, clock: emptyWorkflowClock },
      busy: "",
      act: async () => true,
    }),
  );
  const button = elements(tree).find(
    (node) => (node.props as { children?: unknown }).children === "Open Providers",
  )?.props as { onClick(): void };
  button.onClick();
  expect(openPage).toHaveBeenCalledWith("providers");
});
