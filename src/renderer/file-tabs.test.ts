import { describe, expect, it } from "vitest";
import {
  chatViewLabel,
  chatViews,
  emptyFileTabs,
  fileTabLabel,
  fileTabViews,
  updateFileTabs,
} from "./file-tabs.js";
import { ProjectScope } from "./project-scope.js";

describe("Chat file tabs", () => {
  it("retains every pinned target in a grouped request preview without reusing a single-target tab", () => {
    const scope = {
      kind: "relay" as const,
      conversationId: "relay",
      generation: 1,
      targetId: "a",
      reviewId: "review-a",
    };
    const first = { scope, revisionId: "one", title: "Change files" };
    const related = [first, { ...first, scope: { ...scope, targetId: "b", reviewId: "review-b" } }];
    const action = { type: "revision" as const, reviewId: scope.reviewId, ...first };
    let state = updateFileTabs(emptyFileTabs(), action);
    state = updateFileTabs(state, { ...action, related });
    expect(state.entries).toHaveLength(2);
    expect(state.entries[1]).toMatchObject({ related });
    state = updateFileTabs(state, { ...action, related });
    expect(state.entries).toHaveLength(2);
  });
  it("pins application files to their proposal and owner without replacing revision tabs", () => {
    const scope = {
      kind: "relay" as const,
      conversationId: "relay",
      generation: 2,
      targetId: "target",
      reviewId: "review",
    };
    const preview = {
      scope,
      revisionId: "revision",
      title: "same.ts",
      application: { operationId: "operation", fileId: "file" },
    };
    let state = updateFileTabs(emptyFileTabs(), {
      type: "revision",
      reviewId: "review",
      revisionId: "revision",
      title: "Revision 1",
      scope,
    });
    state = updateFileTabs(state, { type: "application", preview });
    const application = state.active;
    state = updateFileTabs(state, { type: "application", preview });
    expect(state.entries).toHaveLength(2);
    expect(state.active).toBe(application);
    state = updateFileTabs(state, {
      type: "application",
      preview: { ...preview, scope: { ...scope, targetId: "other" } },
    });
    expect(state.entries).toHaveLength(3);
    const tab = state.entries[1];
    if (!tab) throw new Error("Missing application tab");
    expect(fileTabLabel(tab, state.entries)).toBe("Application: same.ts");
    expect(state.entries[0]).toMatchObject({ kind: "revision", scope });
    state = updateFileTabs(state, {
      type: "revision",
      reviewId: "review",
      revisionId: "revision",
      title: "New owner",
      scope: { ...scope, generation: 3 },
    });
    expect(state.entries).toHaveLength(4);
    expect(state.entries[0]).toMatchObject({ scope });
  });
  it("starts on the chat and switches among its views without opening tabs", () => {
    const empty = emptyFileTabs();
    expect(empty).toMatchObject({ view: "chat", entries: [], active: null });
    let state = updateFileTabs(empty, { type: "view", view: "changes" });
    expect(state.view).toBe("changes");
    expect(updateFileTabs(state, { type: "view", view: "changes" })).toBe(state);
    state = updateFileTabs(state, { type: "recall" });
    expect(state.view).toBe("recall");
    state = updateFileTabs(state, { type: "changes" });
    expect(state.view).toBe("changes");
    state = updateFileTabs(state, { type: "view", view: "chat" });
    expect(state).toEqual({ ...empty, view: "chat" });
    expect(chatViews.map(({ id }) => id)).toEqual([
      "chat",
      "changes",
      "files",
      "recall",
      "terminal",
    ]);
    expect(chatViews.map(({ id }) => chatViewLabel(id))).toEqual([
      "Chat",
      "Changes",
      "Files",
      "Memory Recall",
      "Terminal",
    ]);
  });

  it("opens files in the Files view, deduplicates them by path, and Browse shows the Explorer", () => {
    let state = updateFileTabs(emptyFileTabs(), { type: "browse" });
    expect(state).toMatchObject({ view: "files", active: null, entries: [] });
    expect(updateFileTabs(state, { type: "browse" })).toBe(state);
    state = updateFileTabs({ ...state, view: "chat" }, { type: "file", path: "src/main.ts" });
    expect(state.view).toBe("files");
    state = updateFileTabs(state, { type: "file", path: "test/main.ts" });
    const ids = state.entries.map((tab) => tab.id);
    state = updateFileTabs(state, { type: "file", path: "src/main.ts" });
    expect(state.entries.map((tab) => tab.id)).toEqual(ids);
    expect(state.active).toBe(ids[0]);
    state = updateFileTabs(state, { type: "browse" });
    expect(state.active).toBeNull();
    expect(state.entries).toHaveLength(2);
    expect(state.entries.map((tab) => fileTabLabel(tab, state.entries))).toEqual([
      "src/main.ts",
      "test/main.ts",
    ]);
  });

  it("closes the shown file toward the right, then left, and finally shows the Explorer", () => {
    let state = emptyFileTabs();
    for (const path of ["a", "b", "c"]) state = updateFileTabs(state, { type: "file", path });
    const [a, b, c] = state.entries.map((tab) => tab.id);
    if (a === undefined || b === undefined || c === undefined) throw new Error("Missing tabs");
    state = updateFileTabs({ ...state, view: "chat" }, { type: "select", id: b });
    expect(state).toMatchObject({ view: "files", active: b });
    expect(updateFileTabs(state, { type: "select", id: b })).toBe(state);
    state = updateFileTabs(state, { type: "close", id: b });
    expect(state.active).toBe(c);
    state = updateFileTabs(state, { type: "close", id: c });
    expect(state.active).toBe(a);
    state = updateFileTabs(state, { type: "close", id: a });
    expect(state.entries).toEqual([]);
    expect(state.active).toBeNull();
    expect(state.view).toBe("files");
  });

  it("preserves selection when closing background tabs and moving tabs", () => {
    let state = emptyFileTabs();
    for (const path of ["a", "b", "c", "d"]) state = updateFileTabs(state, { type: "file", path });
    const [a, b, c, d] = state.entries.map((tab) => tab.id);
    state = updateFileTabs(state, { type: "move", id: d as number, to: -1 });
    expect(state.entries.map((tab) => tab.id)).toEqual([d, a, b, c]);
    expect(state.active).toBe(d);
    state = updateFileTabs(state, { type: "move", id: a as number, to: 100 });
    expect(state.entries.map((tab) => tab.id)).toEqual([d, b, c, a]);
    state = updateFileTabs(state, { type: "close", id: b as number });
    expect(state.active).toBe(d);
    expect(updateFileTabs(state, { type: "select", id: 99 })).toBe(state);
    expect(updateFileTabs(state, { type: "close", id: 99 })).toBe(state);
    expect(updateFileTabs(state, { type: "move", id: 99, to: 0 })).toBe(state);
  });

  it("keeps the same workspace state and clears all tabs when project or database changes", () => {
    const state = updateFileTabs(emptyFileTabs(), { type: "file", path: "a.txt" });
    expect(updateFileTabs(state, { type: "close", id: 99 })).toBe(state);
    for (const [database, directory] of [
      ["db", "other-project"],
      ["other-db", "project"],
    ] as const)
      expect(new ProjectScope(database, directory).panel("chat").snapshot()).toEqual(
        emptyFileTabs(),
      );
    const tab = state.entries[0];
    if (!tab) throw new Error("Missing tab");
    expect(fileTabLabel(tab, state.entries)).toBe("a.txt");
  });
});

it("keeps project and immutable worker versions distinct even with the same relative path", () => {
  let state = updateFileTabs(emptyFileTabs(), { type: "file", path: "same.ts" });
  for (const worker of ["a", "b"])
    state = updateFileTabs(state, {
      type: "file",
      path: "same.ts",
      source: {
        reviewId: "review",
        revisionId: "one",
        fileKey: `${worker}:same.ts`,
        label: worker,
      },
    });
  state = updateFileTabs(state, {
    type: "file",
    path: "same.ts",
    source: { reviewId: "review", revisionId: "two", fileKey: "a:same.ts", label: "a" },
  });
  expect(state.entries).toHaveLength(4);
  state = updateFileTabs(state, {
    type: "file",
    path: "same.ts",
    source: { reviewId: "review", revisionId: "one", fileKey: "a:same.ts", label: "a" },
  });
  expect(state.entries).toHaveLength(4);
  expect(state.active).toBe(6);
});

it("opens separate pinned revision tabs, deduplicates by review and revision, and supports closing/reopening", () => {
  let state = updateFileTabs(emptyFileTabs(), { type: "changes" });
  expect(state.view).toBe("changes");
  const revision = {
    type: "revision" as const,
    reviewId: "task-a",
    revisionId: "one",
    title: "Revision 1 · Task A",
  };
  state = updateFileTabs(state, revision);
  const first = state.active;
  const firstTab = state.entries.find((tab) => tab.id === first);
  if (first === null || !firstTab) throw new Error("Missing revision tab");
  state = updateFileTabs(state, { ...revision, revisionId: "two", title: "Revision 2 · Task A" });
  state = updateFileTabs(state, { ...revision, reviewId: "task-b" });
  expect(state.entries).toHaveLength(3);
  expect(state.view).toBe("files");
  state = updateFileTabs(state, revision);
  expect(state.entries).toHaveLength(3);
  expect(state.active).toBe(first);
  expect(fileTabLabel(firstTab, state.entries)).toBe(revision.title);
  state = updateFileTabs(state, { type: "changes" });
  expect(state.entries).toHaveLength(3);
  expect(state).toMatchObject({ view: "changes", active: first });
  state = updateFileTabs(state, { type: "close", id: first });
  state = updateFileTabs(state, revision);
  expect(state.active).not.toBe(first);
  expect(state.entries).toHaveLength(3);
});

it("keeps one terminal per chat, opened once and shown again from then on", () => {
  let state = updateFileTabs(emptyFileTabs(), {
    type: "terminal",
    target: { kind: "relay" },
    label: "Relay",
  });
  expect(state).toMatchObject({ view: "terminal", terminal: { label: "Relay" }, entries: [] });
  const terminal = state.terminal;
  state = updateFileTabs(
    { ...state, view: "chat" },
    {
      type: "terminal",
      target: { kind: "relay", conversationId: "other" },
      label: "Other",
    },
  );
  expect(state.view).toBe("terminal");
  expect(state.terminal).toBe(terminal);
});

it("lists each open file tab with its label, title and icon", () => {
  const tabs = [
    { type: "file", path: "src/one.txt" } as const,
    { type: "revision", reviewId: "r", revisionId: "v", title: "Revision 1" } as const,
  ].reduce(updateFileTabs, emptyFileTabs());
  expect(fileTabViews(tabs.entries).map(({ label, title, icon }) => [label, title, icon])).toEqual([
    ["one.txt", "src/one.txt", "document"],
    ["Revision 1", "Revision 1", "file--diff"],
  ]);
});
