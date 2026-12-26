// The app's Projects opener through `useListedProjectOpen`: a listed project opens at once, one
// the snapshot does not list yet opens on the render that first lists it, and only once.
import { beforeEach, expect, it, vi } from "vitest";
import { createHookHarness } from "./support/hook-harness.js";

type Harness = ReturnType<typeof createHookHarness>;
const runtime = vi.hoisted(() => ({ current: undefined as Harness | undefined }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  const hooks = Object.fromEntries(
    Object.keys(runtime.current.hooks).map((name) => [
      name,
      (...args: unknown[]) => {
        if (!runtime.current) throw new Error("Hook runtime missing");
        const hooks = runtime.current.hooks as unknown as Record<
          string,
          (...a: unknown[]) => unknown
        >;
        return hooks[name]?.(...args);
      },
    ]),
  );
  return { ...actual, ...hooks };
});

const { useListedProjectOpen } = await import("../src/renderer/projects-view.js");

let harness: Harness;
beforeEach(() => {
  harness = createHookHarness();
  runtime.current = harness;
});

const alpha = { id: "p-1" };
const added = { id: "p-new" };

it("opens a project once the snapshot lists it, through the latest open it was given", () => {
  const first = vi.fn();
  const render = (projects: { id: string }[], open: (id: string) => void, page = "chat") =>
    harness.render(() => useListedProjectOpen(projects, "db", open, page));
  const request = render([alpha], first);
  request("p-1");
  expect(first).toHaveBeenCalledWith("p-1");
  request("p-new");
  expect(first).toHaveBeenCalledTimes(1);
  // The app's open is a new function each render: the latest one opens the project.
  const latest = vi.fn();
  expect(render([alpha, added], latest)).toBe(request);
  expect(latest).toHaveBeenCalledWith("p-new");
  render([alpha, added], latest);
  expect(latest).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledTimes(1);
});

it("opens nothing for a project chosen unlisted once the user has gone to another page", () => {
  const open = vi.fn();
  const render = (projects: { id: string }[], page: string) =>
    harness.render(() => useListedProjectOpen(projects, "db", open, page));
  const request = render([alpha], "chat");
  request("p-new");
  // The user opens Settings before the snapshot lists the project, which it then does.
  render([alpha], "settings");
  render([alpha, added], "settings");
  expect(open).not.toHaveBeenCalled();
});
