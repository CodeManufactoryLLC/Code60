import { afterEach, describe, expect, it, vi } from "vitest";
import type { Snapshot, StartRequest } from "../src/bridge/index.js";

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

import { ProjectPicker } from "../src/renderer/plugins/projects.js";
import { NewRun, NewSession } from "../src/renderer/run-dialogs.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
afterEach(() => {
  harness().unmount();
});

const alpha = {
  id: "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a",
  path: "/repos/alpha",
  active: false,
  loaded: false,
};
const beta = {
  id: "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b",
  path: "/repos/beta",
  active: false,
  loaded: false,
};
const request = {
  agents: ["claude"],
  allow: [],
  allowAll: false,
  prompt: "Fix it",
} as unknown as StartRequest;

function setup(initialProject: string | undefined) {
  const onStart = vi.fn(async () => {});
  const snapshot = {} as unknown as Snapshot;
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        NewSession({
          snapshot,
          projects: [alpha, beta],
          initialProject,
          busy: false,
          error: "",
          onClose: vi.fn(),
          onStart,
        }),
      ),
    );
    return tree;
  };
  render();
  // The dialog is one form: the project picker sits inside it, above the prompt.
  const form = () => {
    const node = tree.find((entry) => entry.type === NewRun);
    if (!node) throw new Error("No form");
    return node.props;
  };
  const pickerNode = () => form().projectPicker as Node;
  const picker = () => pickerNode().props;
  const call = (name: string, ...args: unknown[]) => {
    const handler = form()[name];
    if (typeof handler !== "function") throw new Error(`No ${name}`);
    return handler(...args);
  };
  return { onStart, render, form, pickerNode, picker, call };
}

describe("New Session", () => {
  it("starts in the project shown at first, or the one chosen", async () => {
    const shown = setup(beta.id);
    expect(shown.pickerNode().type).toBe(ProjectPicker);
    expect(shown.picker().project).toEqual(beta);
    (shown.picker().onChoose as (id: string) => void)(alpha.id);
    shown.render();
    expect(shown.picker().project).toEqual(alpha);
    await shown.call("onStart", request);
    expect(shown.onStart).toHaveBeenCalledWith({ ...request, projectId: alpha.id });
  });

  it("starts in the first project when none was shown", async () => {
    const first = setup(undefined);
    expect(first.form().startDisabled).toBe(false);
    await first.call("onStart", request);
    expect(first.onStart).toHaveBeenCalledWith({ ...request, projectId: alpha.id });
  });
});
