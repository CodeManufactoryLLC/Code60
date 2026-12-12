import { expect, it, vi } from "vitest";
import type { ProjectSearchOpened } from "../bridge/index.js";
import { type SearchOpenView, searchResultReady } from "./search-open.js";

const result = (
  source: Partial<ProjectSearchOpened["source"]>,
  conversation = false,
): ProjectSearchOpened =>
  ({
    revision: 5,
    projectId: "alpha",
    databaseEpoch: 1,
    conversation,
    archived: false,
    source: { kind: "file", project: { path: "/alpha", name: "alpha" }, ...source },
  }) as ProjectSearchOpened;
const view = (extra: Partial<SearchOpenView> = {}): SearchOpenView => ({
  databaseEpoch: 1,
  revision: 5,
  projectInstanceId: "beta",
  chat: { run: { id: "beta-chat" } } as SearchOpenView["chat"],
  ...extra,
});
const ports = () => ({
  showProject: vi.fn(async (_project: string, _run?: string, _current?: () => boolean) => {}),
  setTarget: vi.fn(),
  setError: vi.fn(),
});
/** Whether the port cleared `target`, and left any other result alone. */
const dropped = (port: ReturnType<typeof ports>, target: ProjectSearchOpened) => {
  const update = port.setTarget.mock.lastCall?.[0] as
    | ((current: ProjectSearchOpened | null) => ProjectSearchOpened | null)
    | undefined;
  const other = result({ path: "other" });
  return update?.(target) === null && update(other) === other;
};

it("drops a result from another database and waits for the revision that opened it", () => {
  const target = result({ path: "README.md" });
  const port = ports();
  expect(
    searchResultReady(target, view({ databaseEpoch: 2 }), "/beta", { current: null }, port),
  ).toBe(false);
  expect(dropped(port, target)).toBe(true);
  expect(searchResultReady(target, undefined, undefined, { current: null }, port)).toBe(false);
  expect(searchResultReady(target, view({ revision: 4 }), "/beta", { current: null }, port)).toBe(
    false,
  );
  expect(port.showProject).not.toHaveBeenCalled();
});

it("shows a file result's project once, then opens it when that project is shown", () => {
  const target = result({ path: "README.md" });
  const port = ports();
  const asked = { current: null as ProjectSearchOpened | null };
  expect(searchResultReady(target, view(), "/beta", asked, port)).toBe(false);
  expect(searchResultReady(target, view(), "/beta", asked, port)).toBe(false);
  expect(port.showProject).toHaveBeenCalledTimes(1);
  expect(port.showProject).toHaveBeenCalledWith("alpha", undefined, expect.any(Function));
  const current = port.showProject.mock.calls[0]?.[2] as () => boolean;
  expect(current()).toBe(true);
  expect(
    searchResultReady(target, view({ projectInstanceId: "alpha" }), "/alpha", asked, port),
  ).toBe(true);
  asked.current = null;
  expect(current()).toBe(false);
});

it("shows a chat result's own chat, and opens a worker result straight away", () => {
  const chat = result({ kind: "message", runId: "alpha-chat" }, true);
  const port = ports();
  const shownElsewhere = view({ projectInstanceId: "alpha" });
  expect(searchResultReady(chat, shownElsewhere, "/alpha", { current: null }, port)).toBe(false);
  expect(port.showProject).toHaveBeenCalledWith("alpha", "alpha-chat", expect.any(Function));
  const shown = view({ projectInstanceId: "alpha", chat: { run: { id: "alpha-chat" } } as never });
  expect(searchResultReady(chat, shown, "/alpha", { current: null }, port)).toBe(true);
  const worker = result({ kind: "message", runId: "worker" });
  expect(searchResultReady(worker, view(), "/beta", { current: null }, ports())).toBe(true);
  expect(
    searchResultReady(result({ kind: "project" }), view(), "/beta", { current: null }, ports()),
  ).toBe(true);
});

it("drops a result whose project could not be shown and reports why", async () => {
  const target = result({ path: "README.md" });
  const port = {
    ...ports(),
    showProject: vi.fn(async () => Promise.reject(new Error("Project gone"))),
  };
  expect(searchResultReady(target, view(), "/beta", { current: null }, port)).toBe(false);
  await vi.waitFor(() => expect(port.setError).toHaveBeenCalledWith("Project gone."));
  expect(dropped(port, target)).toBe(true);
});
