import { expect, it, vi } from "vitest";
import type { ApplicationClient } from "../src/bridge/index.js";
import { ReviewFlow, SnapshotPicker } from "../src/renderer/review-flow.js";
import { ReviewPanel } from "../src/renderer/review-panel.js";
import { elements } from "./support/hook-harness.js";

const harness = await vi.hoisted(async () => {
  const { createHookHarness } = await import("./support/hook-harness.js");
  return createHookHarness();
});
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...harness.hooks,
}));

it("keeps a pinned selection across refreshes and falls back to the newest visible snapshot", async () => {
  const empty = { id: "empty", files: [], errors: [] };
  const failure = { ...empty, id: "failure", errors: [{ error: "Unavailable" }] };
  const reverted = { ...empty, id: "reverted" };
  const review = { revisions: [empty, failure, reverted, { ...empty, id: "duplicate" }] };
  const taskAction = vi.fn(async () => ({}));
  const api = {
    readReview: async () => review,
    taskAction,
    cancelDiff: async () => {},
  } as unknown as ApplicationClient;
  const props: Parameters<typeof ReviewFlow>[0] = {
    api,
    scope: {
      kind: "project",
      project: "folder",
      projectId: "project",
      databaseEpoch: 1,
      reviewId: "review",
      chatId: "chat",
      live: false,
    },
    active: true,
    hint: 0,
  };
  const render = () => {
    const child = ReviewFlow(props);
    const nodes = elements(harness.render(() => child.type(child.props)));
    const picker = nodes.find(({ type }) => type === SnapshotPicker);
    return {
      revision: nodes.find(({ type }) => type === ReviewPanel)?.props.revisionId,
      picker: picker && SnapshotPicker(picker.props as Parameters<typeof SnapshotPicker>[0]),
    };
  };
  try {
    await vi.waitFor(() => expect(render().revision).toBe("reverted"));
    const input = elements(render().picker).find(({ props }) => props.labelText === "Snapshot");
    if (!input) throw new Error("Missing Snapshot selector");
    (input.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: "failure" },
    });
    expect(render().revision).toBe("failure");
    props.hint++;
    render();
    await vi.waitFor(() => expect(taskAction).toHaveBeenCalledTimes(2));
    expect(render().revision).toBe("failure");
    review.revisions = [empty, { ...failure, id: "next" }];
    props.hint++;
    await vi.waitFor(() => expect(render().revision).toBe("next"));
    review.revisions = [empty];
    props.hint++;
    await vi.waitFor(() => expect(render().revision).toBeUndefined());
  } finally {
    harness.unmount();
  }
});
