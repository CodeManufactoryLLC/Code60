import { expect, it, vi } from "vitest";
import type { ProjectSearchOpened } from "../bridge/index.js";
import {
  intendFile,
  intendingShow,
  intendNext,
  runChat,
  type SearchOpenView,
  searchResultReady,
  shownProjectChat,
} from "./search-open.js";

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
  projectId: "beta",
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
  expect(searchResultReady(target, view({ projectId: "alpha" }), "/alpha", asked, port)).toBe(true);
  asked.current = null;
  expect(current()).toBe(false);
});

it("shows a chat result's own chat, and opens a worker result straight away", () => {
  const chat = result({ kind: "message", runId: "alpha-chat" }, true);
  const port = ports();
  const shownElsewhere = view({ projectId: "alpha" });
  expect(searchResultReady(chat, shownElsewhere, "/alpha", { current: null }, port)).toBe(false);
  expect(port.showProject).toHaveBeenCalledWith("alpha", "alpha-chat", expect.any(Function));
  const shown = view({ projectId: "alpha", chat: { run: { id: "alpha-chat" } } as never });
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

it("says which tab a result's chat takes, just before the chat shows", async () => {
  const intend = vi.fn();
  const show = vi.fn(async (_project: string, _run?: string, _current?: () => boolean) => {});
  await intendingShow(show, undefined, intend, () => "alpha-chat")("alpha");
  expect(intend).not.toHaveBeenCalled();
  expect(show).toHaveBeenCalledWith("alpha");
  await intendingShow(show, "new", intend, () => "alpha-chat")("alpha", "run", () => true);
  expect(intend).toHaveBeenCalledWith("new", "alpha-chat");
  expect(show).toHaveBeenLastCalledWith("alpha", "run", expect.any(Function));
  intendNext("keep", intend);
  expect(intend).toHaveBeenLastCalledWith("keep", "");
  intendNext(undefined, intend);
  expect(intend).toHaveBeenCalledTimes(2);
});

it("gives a file's tab to the chat on show, unless showing its project already took it", () => {
  const intend = vi.fn();
  intendFile(undefined, false, "chat-1", intend);
  expect(intend).not.toHaveBeenCalled();
  // The project's chat was on show already: it takes the tab now.
  intendFile("new", false, "chat-1", intend);
  expect(intend).toHaveBeenLastCalledWith("new", "chat-1");
  // Showing the project for the file took the tab; a later double-click still keeps it.
  intendFile("new", true, "chat-1", intend);
  expect(intend).toHaveBeenCalledTimes(1);
  intendFile("keep", true, "chat-1", intend);
  expect(intend).toHaveBeenLastCalledWith("keep", "chat-1");
});

it("drops a result's tab choice when its project cannot be shown, so no later chat takes it", async () => {
  const intend = vi.fn();
  const show = vi.fn(async (_project: string) => Promise.reject(new Error("gone")));
  await expect(intendingShow(show, "new", intend, () => "alpha-chat")("alpha")).rejects.toThrow(
    "gone",
  );
  expect(intend).toHaveBeenNthCalledWith(1, "new", "alpha-chat");
  // The choice was for that chat only; it lapses with the failed show.
  expect(intend).toHaveBeenLastCalledWith(undefined, "");
});

it("gives a run's tab choice to its chat when that chat is already on show", () => {
  // The chat on show is the run's own (by its history id or its run id): the choice names it,
  // so it is kept at once and never waits for another chat.
  expect(runChat("run-1", "run-1", undefined)).toBe("run-1");
  expect(runChat("run-1", "conv-1", "run-1")).toBe("conv-1");
  // Another chat is on show: the run's chat is not known yet, so any chat shown next takes it.
  expect(runChat("run-1", "conv-2", "run-2")).toBe("");
  expect(runChat("run-1", undefined, undefined)).toBe("");
});

it("lets a choice lapse with the open it was made for when that open shows no chat", async () => {
  const intend = vi.fn();
  const show = vi.fn(async (_project: string, _run?: string, _current?: () => boolean) => {});
  // A project result whose project has no chat of its own leaves the chat on show unchanged:
  // its "new tab" choice must not wait for whichever chat is opened next.
  await intendingShow(show, "new", intend, () => undefined)("alpha");
  expect(show).toHaveBeenCalledWith("alpha");
  expect(intend).not.toHaveBeenCalled();
  // A kept file result with no chat on show has no tab to keep: the choice lapses too.
  intendFile("keep", true, undefined, intend);
  intendFile("new", false, undefined, intend);
  expect(intend).not.toHaveBeenCalled();
});

it("names the chat a shown project opens, so its choice never goes to another chat", async () => {
  const intend = vi.fn();
  const chatFor = vi.fn((_project: string, _run?: string) => "alpha-chat");
  const show = vi.fn(async (_project: string, _run?: string, _current?: () => boolean) => {});
  await intendingShow(show, "keep", intend, chatFor)("alpha", "run-1");
  expect(chatFor).toHaveBeenCalledWith("alpha", "run-1");
  expect(intend).toHaveBeenCalledWith("keep", "alpha-chat");
});

it("names the chat showing a project shows: the run's own chat, else none", () => {
  const chat = (run: string, extra: object = {}) =>
    ({
      kind: "project",
      projectId: "alpha",
      archived: false,
      run: { id: run, pending: [] },
      ...extra,
    }) as never;
  const chats = [chat("run-1"), chat("run-2", { workers: ["worker-1"] })];
  // A chat's history id is its run's.
  expect(shownProjectChat(chats)("alpha", "run-1")).toBe("run-1");
  expect(shownProjectChat(chats)("alpha", "worker-1")).toBe("run-2");
  // A project with no chat the window can show shows none, so a choice for it lapses.
  expect(shownProjectChat(chats)("beta")).toBeUndefined();
  expect(shownProjectChat([chat("run-3", { archived: true })])("alpha")).toBeUndefined();
});
