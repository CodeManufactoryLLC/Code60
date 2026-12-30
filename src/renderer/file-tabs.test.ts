import { describe, expect, it } from "vitest";
import {
  activeSidecarTab,
  campaignHomeTab,
  emptyFileTabs,
  fileTabLabel,
  fileTabViews,
  showsSidecarFiles,
  sidecarChoices,
  sidecarChoicesFor,
  sidecarPanelLabel,
  updateFileTabs,
  workspacePairAction,
} from "./file-tabs.js";
import { ProjectScope } from "./project-scope.js";

describe("Chat Sidecar tabs", () => {
  it("starts empty so the New Tab page shows, and deduplicates at-most-one views (Explorer, Changes, Memory Recall)", () => {
    const empty = emptyFileTabs();
    expect(empty).toEqual({ entries: [], active: null, nextId: 1 });
    expect(activeSidecarTab(empty)).toBeUndefined();
    expect(showsSidecarFiles(empty)).toBe(false);
    expect(sidecarPanelLabel(empty)).toEqual({ name: "New Tab", emptyLabel: "New Tab" });
    expect(sidecarChoices.map(({ kind, label }) => [kind, label])).toEqual([
      ["explorer", "File Explorer"],
      ["terminal", "Terminal"],
      ["changes", "Changes"],
      ["recall", "Memory Recall"],
      ["subagents", "Subagents"],
    ]);

    let state = updateFileTabs(empty, { type: "browse" });
    expect(state.entries).toEqual([{ id: 1, kind: "explorer" }]);
    expect(state.active).toBe(1);
    expect(showsSidecarFiles(state)).toBe(true);
    expect(updateFileTabs(state, { type: "browse" })).toBe(state);

    state = updateFileTabs(state, { type: "changes" });
    expect(state.entries.map((tab) => tab.kind)).toEqual(["explorer", "changes"]);
    expect(state.active).toBe(2);
    expect(showsSidecarFiles(state)).toBe(false);
    expect(sidecarPanelLabel(state)).toEqual({ name: "Changes", emptyLabel: "Changes" });

    state = updateFileTabs(state, { type: "recall" });
    expect(state.entries.map((tab) => tab.kind)).toEqual(["explorer", "changes", "recall"]);
    expect(state.active).toBe(3);
    expect(sidecarPanelLabel(state)).toEqual({
      name: "Memory Recall",
      emptyLabel: "Memory Recall",
    });

    state = updateFileTabs(state, { type: "subagents" });
    expect(state.entries.map((tab) => tab.kind)).toEqual([
      "explorer",
      "changes",
      "recall",
      "subagents",
    ]);
    expect(state.active).toBe(4);
    expect(sidecarPanelLabel(state)).toEqual({
      name: "Subagents",
      emptyLabel: "Subagents",
    });

    // Re-selecting an already-open at-most-one view focuses it with no side effects.
    state = updateFileTabs(state, { type: "browse" });
    expect(state.entries).toHaveLength(4);
    expect(state.active).toBe(1);
    state = updateFileTabs(state, { type: "changes" });
    expect(state.entries).toHaveLength(4);
    expect(state.active).toBe(2);
    state = updateFileTabs(state, { type: "recall" });
    expect(state.entries).toHaveLength(4);
    expect(state.active).toBe(3);
    state = updateFileTabs(state, { type: "subagents" });
    expect(state.entries).toHaveLength(4);
    expect(state.active).toBe(4);
  });

  it("supports multiple concurrent Terminal tabs with stable ordinal labels", () => {
    let state = updateFileTabs(emptyFileTabs(), {
      type: "terminal",
      target: { kind: "relay" },
      label: "Relay",
    });
    state = updateFileTabs(state, {
      type: "terminal",
      target: { kind: "relay" },
      label: "Relay",
    });
    expect(state.entries).toHaveLength(2);
    expect(fileTabViews(state.entries).map(({ label, icon }) => [label, icon])).toEqual([
      ["Terminal", "terminal"],
      ["Terminal 2", "terminal"],
    ]);
    expect(sidecarPanelLabel(state)).toEqual({ name: "Terminal 2", emptyLabel: "Terminal 2" });

    // Closing Terminal 1 frees ordinal 1 for a later terminal while keeping Terminal 2 intact.
    const firstId = state.entries[0]?.id as number;
    state = updateFileTabs(state, { type: "close", id: firstId });
    expect(fileTabViews(state.entries).map(({ label }) => label)).toEqual(["Terminal 2"]);
    state = updateFileTabs(state, {
      type: "terminal",
      target: null,
      label: "",
    });
    expect(fileTabViews(state.entries).map(({ label, title }) => [label, title])).toEqual([
      ["Terminal 2", "Terminal 2 (Relay)"],
      ["Terminal", "Terminal"],
    ]);
  });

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
    expect(fileTabViews(state.entries).map((view) => view.icon)).toEqual([
      "file--diff",
      "document",
      "document",
    ]);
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

  it("opens associated files alongside Explorer and deduplicates them by path", () => {
    let state = updateFileTabs(emptyFileTabs(), { type: "browse" });
    const explorerId = state.active;
    state = updateFileTabs(state, { type: "file", path: "src/main.ts" });
    state = updateFileTabs(state, { type: "file", path: "test/main.ts" });
    const ids = state.entries.map((tab) => tab.id);
    state = updateFileTabs(state, { type: "file", path: "src/main.ts" });
    expect(state.entries.map((tab) => tab.id)).toEqual(ids);
    expect(state.active).toBe(ids[1]);
    expect(showsSidecarFiles(state)).toBe(true);
    expect(sidecarPanelLabel(state)).toEqual({
      name: "Files",
      emptyLabel: "Files",
      fileTitle: "src/main.ts",
    });
    state = updateFileTabs(state, { type: "browse" });
    expect(state.active).toBe(explorerId);
    expect(state.entries.map((tab) => fileTabLabel(tab, state.entries))).toEqual([
      "Files: Repo",
      "src/main.ts",
      "test/main.ts",
    ]);
  });

  it("closes the active tab toward the right, then left, and finally empties the Sidecar", () => {
    let state = emptyFileTabs();
    for (const path of ["a", "b", "c"]) state = updateFileTabs(state, { type: "file", path });
    const [a, b, c] = state.entries.map((tab) => tab.id);
    if (a === undefined || b === undefined || c === undefined) throw new Error("Missing tabs");
    state = updateFileTabs(state, { type: "select", id: b });
    expect(state.active).toBe(b);
    expect(updateFileTabs(state, { type: "select", id: b })).toBe(state);
    state = updateFileTabs(state, { type: "close", id: b });
    expect(state.active).toBe(c);
    state = updateFileTabs(state, { type: "close", id: c });
    expect(state.active).toBe(a);
    state = updateFileTabs(state, { type: "close", id: a });
    expect(state.entries).toEqual([]);
    expect(state.active).toBeNull();
  });

  it("preserves selection when closing background tabs and moving tabs", () => {
    let state = emptyFileTabs();
    for (const path of ["a", "b", "c", "d"]) state = updateFileTabs(state, { type: "file", path });
    const [a, b, c, d] = state.entries.map((tab) => tab.id);
    state = updateFileTabs(state, { type: "move", id: d as number, to: -1 });
    expect(state.entries.map((tab) => tab.id)).toEqual([d, a, b, c]);
    expect(state.active).toBe(d);
    expect(updateFileTabs(state, { type: "move", id: d as number, to: 0 })).toBe(state);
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
  const workerAOneId = state.entries[1]?.id;
  state = updateFileTabs(state, {
    type: "file",
    path: "same.ts",
    source: { reviewId: "review", revisionId: "one", fileKey: "a:same.ts", label: "a" },
  });
  expect(state.entries).toHaveLength(4);
  expect(state.active).toBe(workerAOneId);
  expect(showsSidecarFiles(state)).toBe(false);
});

it("opens separate pinned revision tabs alongside Changes, deduplicates by review and revision, and supports closing/reopening", () => {
  let state = updateFileTabs(emptyFileTabs(), { type: "changes" });
  const changesId = state.active;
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
  expect(state.entries).toHaveLength(4);
  state = updateFileTabs(state, revision);
  expect(state.entries).toHaveLength(4);
  expect(state.active).toBe(first);
  expect(fileTabLabel(firstTab, state.entries)).toBe(revision.title);
  state = updateFileTabs(state, { type: "changes" });
  expect(state.active).toBe(changesId);
  state = updateFileTabs(state, { type: "close", id: first });
  state = updateFileTabs(state, revision);
  expect(state.active).not.toBe(first);
  expect(state.entries).toHaveLength(4);
});

it("lists each open Sidecar tab with its label, title and icon", () => {
  const tabs = [
    { type: "browse" } as const,
    { type: "changes" } as const,
    { type: "recall" } as const,
    { type: "file", path: "src/one.txt" } as const,
    { type: "revision", reviewId: "r", revisionId: "v", title: "Revision 1" } as const,
  ].reduce(updateFileTabs, emptyFileTabs());
  expect(fileTabViews(tabs.entries).map(({ label, title, icon }) => [label, title, icon])).toEqual([
    ["Files: Repo", "File Explorer", "folder"],
    ["Changes", "Changes", "file--diff"],
    ["Memory Recall", "Memory Recall", "book"],
    ["one.txt", "src/one.txt", "document"],
    ["Revision 1", "Revision 1", "file--diff"],
  ]);
});

describe("Chat Sidecar Workspace tab", () => {
  it("offers a Workspace tab beside the File Explorer only to a campaign's own chats", () => {
    expect(sidecarChoicesFor(false)).toBe(sidecarChoices);
    expect(sidecarChoicesFor(true).map(({ kind, label, icon }) => [kind, label, icon])).toEqual([
      ["explorer", "File Explorer", "folder"],
      ["workspace", "Workspace", "workspace"],
      ["terminal", "Terminal", "terminal"],
      ["changes", "Changes", "file--diff"],
      ["recall", "Memory Recall", "book"],
      ["subagents", "Subagents", "ai-agent"],
    ]);
  });

  it("keeps one Workspace tab and one tab per workspace file, apart from project files", () => {
    let state = updateFileTabs(emptyFileTabs(), { type: "browse" });
    state = updateFileTabs(state, { type: "workspace" });
    expect(state.entries.map((tab) => tab.kind)).toEqual(["explorer", "workspace"]);
    expect(updateFileTabs(state, { type: "workspace" })).toBe(state);
    // The workspace is not the project: its tabs need no project file polling.
    expect(showsSidecarFiles(state)).toBe(false);
    expect(sidecarPanelLabel(state)).toEqual({ name: "Workspace", emptyLabel: "Workspace" });

    state = updateFileTabs(state, { type: "file", path: "campaign.md" });
    state = updateFileTabs(state, { type: "workspace-file", path: "campaign.md" });
    state = updateFileTabs(state, { type: "workspace-file", path: "notes/campaign.md" });
    expect(state.entries.map((tab) => tab.kind)).toEqual([
      "explorer",
      "workspace",
      "file",
      "workspace-file",
      "workspace-file",
    ]);
    const again = updateFileTabs(state, { type: "workspace-file", path: "campaign.md" });
    expect(again.entries).toBe(state.entries);
    expect(again.active).toBe(4);
    expect(showsSidecarFiles(again)).toBe(false);
    expect(sidecarPanelLabel(again)).toEqual({
      name: "Workspace",
      emptyLabel: "Workspace",
      fileTitle: "Workspace: campaign.md",
    });
    // Two workspace files of one name show their paths; the project file keeps its name.
    expect(
      fileTabViews(state.entries).map(({ label, title, icon }) => [label, title, icon]),
    ).toEqual([
      ["Files: Repo", "File Explorer", "folder"],
      ["Files: Workspace", "Workspace", "workspace"],
      ["campaign.md", "campaign.md", "document"],
      ["campaign.md", "Workspace: campaign.md", "document"],
      ["notes/campaign.md", "Workspace: notes/campaign.md", "document"],
    ]);
  });

  it.each(["browse", "workspace"] as const)("names the pair when opening %s first", (type) => {
    const state = updateFileTabs(emptyFileTabs(), workspacePairAction({ type }));
    expect(
      fileTabViews(state.entries, true).map(({ id, label, title }) => [
        label,
        title,
        id === state.active,
      ]),
    ).toEqual([
      ["Files: Repo", "File Explorer", type === "browse"],
      ["Files: Workspace", "Workspace", type === "workspace"],
    ]);
  });

  it.each(["browse", "workspace"] as const)(
    "restores only the missing %s beside its partner",
    (type) => {
      const open = workspacePairAction({ type });
      const partner = workspacePairAction({ type: type === "browse" ? "workspace" : "browse" });
      let state = updateFileTabs(emptyFileTabs(), { type: "changes" });
      state = updateFileTabs(state, open);
      state = updateFileTabs(state, { type: "file", path: "notes.txt" });
      const original = state.entries;
      const closing = type === "browse" ? 1 : 2;
      const survivor = type === "browse" ? 2 : 1;
      for (const [action, index] of [
        [partner, survivor],
        [open, closing],
      ] as const) {
        state = updateFileTabs(state, action);
        expect(state.entries).toEqual(original);
        expect(state.active).toBe(original[index]?.id);
        expect(updateFileTabs(state, action)).toBe(state);
      }
      const removed = original[closing];
      if (!removed) throw new Error("Missing tree tab");
      state = updateFileTabs(state, { type: "close", id: removed.id });
      state = updateFileTabs(state, partner);
      expect(state.entries).toEqual([original[0], original[survivor], original[3]]);
      expect(state.active).toBe(original[survivor]?.id);
      const id = state.nextId;
      state = updateFileTabs(state, open);
      expect(state.entries).toEqual(
        original.map((tab, i) => (i === closing ? { ...tab, id } : tab)),
      );
      expect(state.active).toBe(id);
      expect(state.nextId).toBe(id + 1);
    },
  );

  it("opens the File Explorer and Workspace together in a campaign chat, each still closable", () => {
    const kinds = (tabs: ReturnType<typeof emptyFileTabs>) => tabs.entries.map(({ kind }) => kind);
    expect(workspacePairAction({ type: "browse" })).toEqual({ type: "browse", pair: true });
    expect(workspacePairAction({ type: "workspace" })).toEqual({ type: "workspace", pair: true });
    expect(workspacePairAction({ type: "changes" })).toEqual({ type: "changes" });

    // Choosing File Explorer brings the Workspace beside it; the Explorer stays on show.
    let state = updateFileTabs(emptyFileTabs(), workspacePairAction({ type: "browse" }));
    expect(state).toEqual({
      entries: [
        { id: 1, kind: "explorer" },
        { id: 2, kind: "workspace" },
      ],
      active: 1,
      nextId: 3,
    });
    // Closed, the Workspace stays closed while the Explorer is open; + brings it back.
    state = updateFileTabs(state, { type: "close", id: 2 });
    expect(kinds(updateFileTabs(state, workspacePairAction({ type: "browse" })))).toEqual([
      "explorer",
    ]);
    state = updateFileTabs(state, { type: "terminal", target: null, label: "Chat" });
    state = updateFileTabs(state, workspacePairAction({ type: "workspace" }));
    expect(kinds(state)).toEqual(["explorer", "workspace", "terminal"]);
    expect(activeSidecarTab(state)?.kind).toBe("workspace");

    // Choosing Workspace first brings the Explorer before it.
    state = updateFileTabs(emptyFileTabs(), { type: "changes" });
    state = updateFileTabs(state, workspacePairAction({ type: "workspace" }));
    expect(kinds(state)).toEqual(["changes", "explorer", "workspace"]);
    expect(activeSidecarTab(state)?.kind).toBe("workspace");
    expect(state.nextId).toBe(4);

    // Other chats open the File Explorer alone.
    expect(kinds(updateFileTabs(emptyFileTabs(), { type: "browse" }))).toEqual(["explorer"]);
  });
});

describe("Chat Sidecar Campaign Home tab", () => {
  it("offers Campaign Home first, only in a campaign's chats, with every other choice as it was", () => {
    // No campaign: the very same choices as before, with or without a workspace.
    expect(sidecarChoicesFor(false, false)).toBe(sidecarChoices);
    expect(sidecarChoicesFor(true, false)).toEqual(sidecarChoicesFor(true));
    for (const workspace of [false, true]) {
      const [first, ...rest] = sidecarChoicesFor(workspace, true);
      expect(first).toEqual({ kind: "campaign-home", label: "Campaign Home", icon: "home" });
      expect(rest).toEqual(sidecarChoicesFor(workspace));
    }
  });

  it("keeps at most one Campaign Home tab in a chat, and opening it again selects it", () => {
    let state = updateFileTabs(emptyFileTabs(), { type: "campaign-home" });
    expect(state.entries).toEqual([{ id: 1, kind: "campaign-home" }]);
    expect(state.active).toBe(1);
    expect(campaignHomeTab(state)).toEqual({ id: 1, kind: "campaign-home" });
    // Open and selected already: nothing changes.
    expect(updateFileTabs(state, { type: "campaign-home" })).toBe(state);
    state = updateFileTabs(state, { type: "changes" });
    expect(state.active).toBe(2);
    const again = updateFileTabs(state, { type: "campaign-home" });
    expect(again.entries.map((tab) => tab.kind)).toEqual(["campaign-home", "changes"]);
    expect(again.active).toBe(1);
    expect(again.nextId).toBe(state.nextId);
  });

  it("remembers that the Sidecar has had a Campaign Home tab, also once it is closed", () => {
    expect(emptyFileTabs().campaignHomeOpened).toBeUndefined();
    const other = updateFileTabs(emptyFileTabs(), { type: "changes" });
    expect(other.campaignHomeOpened).toBeUndefined();
    const opened = updateFileTabs(other, { type: "campaign-home" });
    expect(opened.campaignHomeOpened).toBe(true);
    const closed = updateFileTabs(opened, { type: "close", id: 2 });
    expect(campaignHomeTab(closed)).toBeUndefined();
    expect(closed.campaignHomeOpened).toBe(true);
    // Later tabs keep the record.
    expect(updateFileTabs(closed, { type: "recall" }).campaignHomeOpened).toBe(true);
  });

  it("is labelled Campaign Home, and reads no project files", () => {
    const state = updateFileTabs(updateFileTabs(emptyFileTabs(), { type: "browse" }), {
      type: "campaign-home",
    });
    expect(fileTabViews(state.entries)[1]).toEqual({
      id: 2,
      label: "Campaign Home",
      title: "Campaign Home",
      icon: "home",
    });
    expect(sidecarPanelLabel(state)).toEqual({
      name: "Campaign Home",
      emptyLabel: "Campaign Home",
    });
    expect(showsSidecarFiles(state)).toBe(false);
  });

  it("closes, selects and moves by the rules of every other Sidecar tab", () => {
    let state = updateFileTabs(emptyFileTabs(), { type: "browse" });
    state = updateFileTabs(state, { type: "campaign-home" });
    state = updateFileTabs(state, { type: "changes" });
    state = updateFileTabs(state, { type: "move", id: 2, to: 0 });
    expect(state.entries.map((tab) => tab.kind)).toEqual(["campaign-home", "explorer", "changes"]);
    state = updateFileTabs(state, { type: "select", id: 2 });
    state = updateFileTabs(state, { type: "close", id: 2 });
    expect(state.entries.map((tab) => tab.kind)).toEqual(["explorer", "changes"]);
    expect(campaignHomeTab(state)).toBeUndefined();
    // The tab after the closed one is selected, as for any tab.
    expect(state.active).toBe(1);
    // A campaign chat's Explorer and Workspace pair is not touched by it.
    expect(workspacePairAction({ type: "campaign-home" })).toEqual({ type: "campaign-home" });
  });

  it("is separate in every chat's Sidecar", () => {
    const scope = new ProjectScope("p", "/project");
    const one = scope.panel("one");
    const two = scope.panel("two");
    one.act({ type: "campaign-home" });
    expect(one.snapshot().entries.map((tab) => tab.kind)).toEqual(["campaign-home"]);
    expect(two.snapshot().entries).toEqual([]);
  });
});

it("opens a worker file separately and reuses it for new line targets", () => {
  const project = updateFileTabs(emptyFileTabs(), { type: "file", path: "a" });
  const worker = updateFileTabs(project, { type: "file", path: "a", root: "worker", line: 2 });
  expect(worker.entries).toHaveLength(2);
  const moved = updateFileTabs(worker, { type: "file", path: "a", root: "worker", line: 6 });
  expect(moved.entries).toHaveLength(2);
  expect(activeSidecarTab(moved)).toMatchObject({ path: "a", root: "worker", line: 6 });
});
