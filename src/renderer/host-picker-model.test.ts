import { describe, expect, it, vi } from "vitest";
import type { Choice, Choices } from "../bridge/index.js";
import {
  canChooseEntry,
  chooserBody,
  disabledReason,
  findNode,
  isRowDisabled,
  PickerModel,
  type PickerNode,
  pathOf,
  pickerView,
  revealLocation,
  selectionNote,
  toNodes,
  updateNode,
  withChildren,
  withNextPage,
} from "./host-picker-model.js";

const dir = (id: string, name: string, extra: Partial<Choice> = {}): Choice => ({
  id,
  name,
  directory: true,
  ...extra,
});
const listing = (entries: Choice[], extra: Partial<Choices> = {}): Choices => ({
  directory: "/",
  entries: [dir("self", "."), dir("up", ".."), ...entries],
  truncated: false,
  ...extra,
});

describe("HostPicker tree helpers", () => {
  it("disables unavailable, out-of-root and blocked rows, and explains why", () => {
    const unavailable = dir("1", "/Volumes/Offline", {
      unavailable: true,
      unavailableReason: "Path not found or inaccessible",
    });
    const outside = dir("2", "ext", {
      kind: "symlink-outside-root",
      symlinkHint: "Points outside configured roots. Run: code60 roots add /ext",
    });
    const blocked = dir("3", ".git", {
      restriction: "blocked",
      restrictionReason: "Internal folder",
    });
    const warn = dir("4", ".ssh", { restriction: "warn" });
    expect(isRowDisabled(unavailable)).toBe(true);
    expect(isRowDisabled(outside)).toBe(true);
    expect(isRowDisabled(blocked)).toBe(true);
    expect(isRowDisabled(warn)).toBe(false);
    expect(disabledReason(unavailable)).toBe("Path not found or inaccessible");
    expect(disabledReason(outside)).toContain("code60 roots add");
    expect(disabledReason(blocked)).toBe("Internal folder");
    expect(disabledReason(warn)).toBeUndefined();
  });

  it("drops the dot entries and carries the next page offset", () => {
    const page = listing([dir("a", "alpha"), dir("b", "beta")], {
      truncated: true,
      nextOffset: 200,
    });
    expect(toNodes(page).map((node) => node.entry.name)).toEqual(["alpha", "beta"]);
    const node = withChildren({ entry: dir("root", "/root") }, page);
    expect(node.children?.map((child) => child.entry.id)).toEqual(["a", "b"]);
    expect(node.more).toBe(200);
  });

  it("finds and updates nodes at any depth without touching the rest", () => {
    const tree: PickerNode[] = [
      {
        entry: dir("r", "/r"),
        children: [{ entry: dir("c", "child"), children: [{ entry: dir("g", "grand") }] }],
      },
      { entry: dir("s", "/s") },
    ];
    expect(findNode(tree, "g")?.entry.name).toBe("grand");
    expect(findNode(tree, "missing")).toBeUndefined();
    const next = updateNode(tree, "c", (node) => ({ ...node, children: [] }));
    expect(findNode(next, "c")?.children).toEqual([]);
    expect(next[1]).toBe(tree[1]);
  });

  it("builds a selected folder's full path from its root", () => {
    const tree: PickerNode[] = [
      {
        entry: dir("r", "/home/ann"),
        children: [{ entry: dir("c", "work"), children: [{ entry: dir("g", "api") }] }],
      },
      { entry: dir("s", "/"), children: [{ entry: dir("t", "tmp") }] },
    ];
    expect(pathOf(tree, "r")).toBe("/home/ann");
    expect(pathOf(tree, "g")).toBe("/home/ann/work/api");
    expect(pathOf(tree, "t")).toBe("/tmp");
    expect(pathOf(tree, "missing")).toBeUndefined();
  });

  it("joins a Windows root's folders with its own separator", () => {
    const tree: PickerNode[] = [
      {
        entry: dir("r", "C:\\Users\\ann"),
        children: [{ entry: dir("c", "work"), children: [{ entry: dir("g", "api") }] }],
      },
      { entry: dir("d", "D:\\"), children: [{ entry: dir("t", "data") }] },
    ];
    expect(pathOf(tree, "g")).toBe("C:\\Users\\ann\\work\\api");
    expect(pathOf(tree, "t")).toBe("D:\\data");
  });

  it("opens the tree down to the server's starting location", () => {
    const tops = toNodes({
      directory: "Workspace roots",
      isRootsView: true,
      entries: [dir("r1", "/home/ann"), dir("r2", "/srv")],
      truncated: false,
    });
    const crumbs = [{ label: "/home/ann" }, { label: "work" }, { label: "api" }];
    const listings = [
      listing([dir("w", "work"), dir("x", "other")]),
      listing([dir("a", "api"), dir("b", "web")]),
      listing([dir("src", "src")]),
    ];
    const reveal = revealLocation(tops, crumbs, listings);
    expect(reveal.target).toBe("a");
    expect(reveal.expanded).toEqual(["r1", "w", "a"]);
    expect(findNode(reveal.nodes, "src")?.entry.name).toBe("src");
    expect(findNode(reveal.nodes, "x")?.children).toBeUndefined();
    expect(reveal.nodes[1]?.children).toBeUndefined();
  });

  it("leaves the tree collapsed when the start location is not under a listed root", () => {
    const tops = toNodes({
      directory: "Workspace roots",
      isRootsView: true,
      entries: [dir("r1", "/home/ann")],
      truncated: false,
    });
    expect(revealLocation(tops, [], []).expanded).toEqual([]);
    expect(revealLocation(tops, [{ label: "/elsewhere" }], [listing([])]).target).toBeUndefined();
  });
});

describe("HostPicker choose rules", () => {
  const repo = dir("r", "api", { isGitRepo: true });
  const plain = dir("p", "notes");
  const file: Choice = { id: "f", name: "work.sqlite", directory: false };
  const blocked = dir("b", ".git", { restriction: "blocked", isGitRepo: true });

  it("chooses folders for projects and new databases, files for opening databases", () => {
    expect(canChooseEntry("folder", plain)).toBe(true);
    expect(canChooseEntry("database-create", plain)).toBe(true);
    expect(canChooseEntry("folder", file)).toBe(false);
    expect(canChooseEntry("database-open", file)).toBe(true);
    expect(canChooseEntry("database-open", plain)).toBe(false);
    expect(canChooseEntry("folder", undefined)).toBe(false);
    expect(canChooseEntry("folder", blocked)).toBe(false);
  });

  it("chooses only Git repository roots for repositories, and says why not", () => {
    expect(canChooseEntry("repository", repo)).toBe(true);
    expect(canChooseEntry("repository", plain)).toBe(false);
    expect(canChooseEntry("repository", blocked)).toBe(false);
    expect(selectionNote("repository", plain)).toBe("Not a Git repository");
    expect(selectionNote("repository", repo)).toBeUndefined();
    expect(selectionNote("repository", blocked)).toBeUndefined();
    expect(selectionNote("folder", plain)).toBeUndefined();
  });
});

describe("chooser requests", () => {
  it("sends only the fields a listing needs", () => {
    expect(chooserBody("i", {})).toEqual({ id: "i" });
    expect(
      chooserBody("i", { directory: "d", createDirectory: "n", offset: 200, rootsView: true }),
    ).toEqual({ id: "i", directory: "d", createDirectory: "n", offset: 200, rootsView: true });
  });

  it("appends the next page of a long folder", () => {
    const node = { entry: dir("r", "/r"), children: [{ entry: dir("a", "a") }], more: 1 };
    const next = withNextPage(node, listing([dir("b", "b")]));
    expect(next.children?.map((child) => child.entry.id)).toEqual(["a", "b"]);
    expect(next.more).toBeUndefined();
    expect(withNextPage({ entry: dir("e", "/e") }, listing([dir("c", "c")])).children).toHaveLength(
      1,
    );
  });
});

/** A fake `/api/chooser` keyed by the folder id (or "roots" / "start"). */
function fakeServer(pages: Record<string, Choices | Error>) {
  const calls: unknown[] = [];
  const request = vi.fn(
    async (visit: Parameters<ConstructorParameters<typeof PickerModel>[1]>[0]) => {
      calls.push(visit);
      if (visit.createDirectory) {
        const made = pages[`${visit.directory}+${visit.createDirectory}`];
        if (made instanceof Error) throw made;
        return listing([]);
      }
      const key = visit.rootsView
        ? "roots"
        : visit.directory
          ? `${visit.directory}${visit.offset ? `@${visit.offset}` : ""}`
          : "start";
      const page = pages[key];
      if (page instanceof Error) throw page;
      if (!page) throw new Error(`No page for ${key}`);
      return page;
    },
  );
  return { request, calls };
}

const roots: Choices = {
  directory: "Workspace roots",
  isRootsView: true,
  entries: [dir("root", "/home/ann", { restriction: "warn", restrictionReason: "Home" })],
  truncated: false,
};
const start: Choices = {
  ...listing([]),
  breadcrumbs: [
    { id: "crumb-root", label: "/home/ann" },
    { id: "crumb-code", label: "code" },
  ],
};
const basePages = (): Record<string, Choices | Error> => ({
  roots,
  start,
  "crumb-root": listing([dir("code", "code"), dir("notes", "notes")]),
  "crumb-code": listing([dir("api", "api", { isGitRepo: true }), dir("web", "web")]),
});

describe("PickerModel", () => {
  it("opens at the server's start location and reveals it, selecting it only for new databases", async () => {
    const { request } = fakeServer(basePages());
    const model = new PickerModel("folder", request);
    const listener = vi.fn();
    const stop = model.subscribe(listener);
    expect(model.getState().loading).toBe(true);
    await model.start();
    const state = model.getState();
    expect(state.loading).toBe(false);
    expect([...state.expanded]).toEqual(["root", "code"]);
    expect(state.reveal).toBe("code");
    expect(state.selected).toBeUndefined();
    expect(findNode(state.nodes, "api")?.entry.name).toBe("api");
    expect(listener).toHaveBeenCalled();
    stop();

    const create = new PickerModel("database-create", fakeServer(basePages()).request);
    await create.start();
    expect(create.getState().selected).toBe("code");
  });

  it("shows the roots when the server starts at the roots view, and reports load failures", async () => {
    const atRoots = new PickerModel(
      "folder",
      fakeServer({ roots, start: { ...roots, breadcrumbs: [] } }).request,
    );
    await atRoots.start();
    expect(atRoots.getState().nodes.map((node) => node.entry.id)).toEqual(["root"]);
    expect(atRoots.getState().expanded.size).toBe(0);

    const failing = new PickerModel("folder", fakeServer({ roots: new Error("offline.") }).request);
    await failing.start();
    expect(failing.getState()).toMatchObject({ loading: false, failure: "offline." });
    const unnamed = new PickerModel("folder", fakeServer({ roots: new Error("") }).request);
    await unnamed.start();
    expect(unnamed.getState().failure).toBe("Could not list folders.");
  });

  it("drops results that arrive after the dialog closes", async () => {
    const { request } = fakeServer(basePages());
    const model = new PickerModel("folder", request);
    const loading = model.start();
    model.dispose();
    await loading;
    expect(model.getState().loading).toBe(true);
    const failing = new PickerModel("folder", fakeServer({ roots: new Error("late") }).request);
    const late = failing.start();
    failing.dispose();
    await late;
    expect(failing.getState().failure).toBe("");
  });

  it("loads a folder when it first opens, pages long folders, and collapses on failure", async () => {
    const pages = basePages();
    pages.web = listing([dir("w1", "w1")], { truncated: true, nextOffset: 200 });
    pages["web@200"] = listing([dir("w2", "w2")]);
    pages.notes = new Error("denied.");
    const { request, calls } = fakeServer(pages);
    const model = new PickerModel("folder", request);
    await model.start();
    model.toggle("web", true);
    await vi.waitFor(() => expect(findNode(model.getState().nodes, "w1")).toBeDefined());
    expect(findNode(model.getState().nodes, "web")?.more).toBe(200);
    await model.loadChildren("web", 200);
    expect(findNode(model.getState().nodes, "web")?.children?.map((n) => n.entry.id)).toEqual([
      "w1",
      "w2",
    ]);
    const before = calls.length;
    model.toggle("web", false);
    model.toggle("web", true);
    expect(calls.length).toBe(before);
    expect(model.getState().expanded.has("web")).toBe(true);
    model.toggle("notes", true);
    await vi.waitFor(() => expect(model.getState().failure).toBe("denied."));
    expect(model.getState().expanded.has("notes")).toBe(false);
  });

  it("ignores a second load of the same folder while the first is pending and shows diagnostics", async () => {
    const pages = basePages();
    pages.web = {
      ...listing([]),
      diagnostic: { category: "posix-permission", message: "No access" },
    };
    const { request } = fakeServer(pages);
    const model = new PickerModel("folder", request);
    await model.start();
    const first = model.loadChildren("web");
    await model.loadChildren("web");
    await first;
    expect(model.getState().failure).toBe("No access");
    expect(request.mock.calls.filter(([visit]) => visit.directory === "web")).toHaveLength(1);
    pages.notes = new Error("");
    await model.loadChildren("notes");
    expect(model.getState().failure).toBe("Could not list this folder.");
    const late = model.loadChildren("api");
    model.dispose();
    await late.catch(() => {});
    expect(findNode(model.getState().nodes, "api")?.children).toBeUndefined();
  });

  it("selects rows that exist, only while nothing else is running", async () => {
    const model = new PickerModel("folder", fakeServer(basePages()).request);
    model.select("api", false);
    expect(model.getState().selected).toBeUndefined();
    await model.start();
    model.select("missing", false);
    model.select("api", true);
    expect(model.getState().selected).toBeUndefined();
    model.select("api", false);
    expect(model.getState().selected).toBe("api");
    expect(pickerView(model.getState(), "folder", false)).toMatchObject({
      chosenPath: "/home/ann/code/api",
      chosenFolder: true,
      canChoose: true,
    });
  });

  it("makes a folder inside the selected one, then selects and reveals it", async () => {
    const pages = basePages();
    const { request, calls } = fakeServer(pages);
    const model = new PickerModel("folder", request);
    await model.start();
    model.select("code", false);
    model.openNameEditor();
    expect(model.getState()).toMatchObject({ folderName: "", folderTouched: false });
    model.setFolderName("bad/name");
    await model.createFolder(false);
    expect(calls.some((call) => (call as { createDirectory?: string }).createDirectory)).toBe(
      false,
    );
    model.setFolderName(" fresh ");
    pages["crumb-code"] = listing([]);
    pages.code = listing([dir("api", "api"), dir("fresh", "fresh")]);
    await model.createFolder(false);
    expect(calls).toContainEqual({ directory: "code", createDirectory: "fresh" });
    expect(model.getState()).toMatchObject({
      selected: "fresh",
      reveal: "fresh",
      folderName: null,
      working: false,
    });
    expect(model.getState().expanded.has("code")).toBe(true);

    model.openNameEditor();
    model.setFolderName("gone");
    pages.code = listing([dir("api", "api")]);
    model.select("code", false);
    await model.createFolder(false);
    expect(model.getState().selected).toBe("code");
    model.closeNameEditor();
    expect(model.getState().folderName).toBeNull();
  });

  it("reports a folder that could not be created and keeps the name", async () => {
    const pages = basePages();
    pages["code+taken"] = new Error("Already exists.");
    const model = new PickerModel("folder", fakeServer(pages).request);
    await model.start();
    model.select("code", false);
    model.openNameEditor();
    model.setFolderName("taken");
    await model.createFolder(false);
    expect(model.getState()).toMatchObject({
      failure: "Already exists.",
      folderName: "taken",
      working: false,
    });
    pages["code+blank"] = new Error("");
    model.setFolderName("blank");
    await model.createFolder(false);
    expect(model.getState().failure).toBe("Could not create the folder.");
    model.setFolderName("later");
    pages["code+later"] = new Error("late");
    const late = model.createFolder(false);
    model.dispose();
    await late;
    // A result that arrives after the dialog closed changes nothing.
    expect(model.getState()).toMatchObject({ failure: "", working: true });
  });

  it("asks before choosing a restricted folder and answers with the acknowledgement", async () => {
    const answer = vi.fn(async () => {});
    const model = new PickerModel("folder", fakeServer(basePages()).request);
    await model.start();
    model.choose(answer, false);
    expect(answer).not.toHaveBeenCalled();
    model.select("root", false);
    model.choose(answer, false);
    expect(model.getState().confirming).toBe(true);
    model.cancelConfirmation();
    expect(model.getState().confirming).toBe(false);
    model.choose(answer, false);
    model.confirm(answer, false);
    await vi.waitFor(() =>
      expect(answer).toHaveBeenCalledWith(true, "root", undefined, { acknowledgeWarning: true }),
    );
    expect(model.getState()).toMatchObject({ confirming: false, showAnswerError: true });
    await vi.waitFor(() => expect(model.getState().working).toBe(false));
    model.select("api", false);
    model.choose(answer, false);
    await vi.waitFor(() =>
      expect(answer).toHaveBeenLastCalledWith(true, "api", undefined, undefined),
    );
  });

  it("sends the filename for a new database, and only repository roots for repositories", async () => {
    const answer = vi.fn(async () => {});
    const create = new PickerModel("database-create", fakeServer(basePages()).request);
    await create.start();
    create.setFilename("bad/name");
    await create.submit(answer, false);
    expect(answer).not.toHaveBeenCalled();
    create.setFilename("work.sqlite");
    await create.submit(answer, false);
    expect(answer).toHaveBeenCalledWith(true, "code", "work.sqlite", undefined);

    const repository = new PickerModel("repository", fakeServer(basePages()).request);
    await repository.start();
    repository.select("web", false);
    expect(pickerView(repository.getState(), "repository", false)).toMatchObject({
      canChoose: false,
      note: "Not a Git repository",
    });
    repository.select("api", false);
    expect(pickerView(repository.getState(), "repository", false).canChoose).toBe(true);
    const slow = vi.fn(async () => {});
    const pending = repository.submit(slow, false);
    repository.dispose();
    await pending;
    expect(repository.getState().working).toBe(true);
  });
});
