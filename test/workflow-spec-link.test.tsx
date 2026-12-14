import { afterEach, describe, expect, it, vi } from "vitest";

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

import { WorkflowSpecLink, type WorkflowSpecs } from "../src/renderer/workflow-spec-link.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};
const projectId = "01900000-0000-4000-8000-000000000001";
const specId = "01900000-0000-4000-8000-000000000002";
const built = "01900000-0000-4000-8000-000000000003";
const other = "01900000-0000-4000-8000-000000000004";

afterEach(() => {
  harness().unmount();
});

/** Renders the link for `workflowId`, then again once its lookup has answered. */
async function show(workflowId: string, specs: WorkflowSpecs) {
  harness().render(() => WorkflowSpecLink({ workflowId, specs }));
  await settle();
  return harness().render(() => WorkflowSpecLink({ workflowId, specs })) as {
    props: { onClick(): void; children: unknown };
  } | null;
}

describe("Open spec on a workflow", () => {
  it("opens the spec a workflow builds, after asking once", async () => {
    const specs = { find: vi.fn(async () => ({ projectId, specId })), open: vi.fn() };
    const link = await show(built, specs);
    expect(link?.props.children).toBe("Open spec");
    link?.props.onClick();
    expect(specs.open).toHaveBeenCalledExactlyOnceWith(projectId, specId);
    expect(specs.find).toHaveBeenCalledExactlyOnceWith(built);
  });

  it("shows nothing for a workflow that builds no spec, or whose spec cannot be read", async () => {
    expect(await show(other, { find: vi.fn(async () => null), open: vi.fn() })).toBeNull();
    harness().unmount();
    const failing = {
      find: vi.fn(async () => {
        throw new Error("Could not reach Code60.");
      }),
      open: vi.fn(),
    };
    expect(await show(other, failing)).toBeNull();
  });

  it("drops the answer for a workflow the page has left", async () => {
    let answer: (value: { projectId: string; specId: string }) => void = () => undefined;
    const specs = {
      find: vi.fn(
        (workflowId: string) =>
          new Promise<{ projectId: string; specId: string } | null>((resolve) => {
            if (workflowId === built) answer = resolve;
            else resolve(null);
          }),
      ),
      open: vi.fn(),
    };
    harness().render(() => WorkflowSpecLink({ workflowId: built, specs }));
    expect(await show(other, specs)).toBeNull();
    answer({ projectId, specId });
    await settle();
    expect(harness().render(() => WorkflowSpecLink({ workflowId: other, specs }))).toBeNull();
  });
});
