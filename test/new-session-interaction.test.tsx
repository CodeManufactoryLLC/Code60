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
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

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
  const snapshot = { configurations: [] } as unknown as Snapshot;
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
  const find = (type: unknown) =>
    tree.find((node) => node.type === type)?.props as
      | (Record<string, (...args: unknown[]) => unknown> & { project?: unknown })
      | undefined;
  const proceed = () => {
    // The modal's buttons sit in its footer prop.
    const footer = tree.flatMap((node) => elements(node.props.footer));
    const button = footer.find((node) => text(node) === "Do not use a run configuration");
    if (typeof button?.props.onClick !== "function") throw new Error("No button");
    button.props.onClick();
    render();
  };
  const call = (type: unknown, name: string, ...args: unknown[]) => {
    const handler = find(type)?.[name];
    if (typeof handler !== "function") throw new Error(`No ${name}`);
    return handler(...args);
  };
  return { onStart, render, find, call, proceed };
}

describe("New Session", () => {
  it("starts in the project shown at first, or the one chosen", async () => {
    const shown = setup(beta.id);
    expect(shown.find(ProjectPicker)?.project).toEqual(beta);
    shown.call(ProjectPicker, "onChoose", alpha.id);
    shown.render();
    expect(shown.find(ProjectPicker)?.project).toEqual(alpha);
    shown.proceed();
    await shown.call(NewRun, "onStart", request);
    expect(shown.onStart).toHaveBeenCalledWith({ ...request, projectId: alpha.id });
  });

  it("starts in the first project when none was shown", async () => {
    const first = setup(undefined);
    first.proceed();
    await first.call(NewRun, "onStart", request);
    expect(first.onStart).toHaveBeenCalledWith({ ...request, projectId: alpha.id });
  });
});
