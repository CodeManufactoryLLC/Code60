import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Choice, Choices } from "../bridge/index.js";
import HostPicker, {
  canChooseEntry,
  disabledReason,
  findNode,
  isRowDisabled,
  type PickerNode,
  pathOf,
  revealLocation,
  selectionNote,
  toNodes,
  updateNode,
  withChildren,
} from "./host-picker.js";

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

describe("HostPicker", () => {
  it("renders a standard folder chooser: a tree, New folder, Cancel and Choose folder", () => {
    const html = renderToStaticMarkup(
      <HostPicker
        session={{ token: "t", generation: 1, controlling: true, version: 1 }}
        interaction={{
          id: "00000000-0000-0000-0000-000000000001",
          kind: "pick",
          picker: "folder",
          title: "Choose folder",
          detail: "Choose a location.",
        }}
        busy={false}
        error=""
        answer={async () => {}}
      />,
    );
    expect(html).toContain("Choose folder");
    expect(html).toContain("New folder");
    expect(html).toContain("Cancel");
    expect(html).toContain("Selected folder");
    expect(html).toContain("None");
    const repository = renderToStaticMarkup(
      <HostPicker
        session={{ token: "t", generation: 1, controlling: true, version: 1 }}
        interaction={{
          id: "00000000-0000-0000-0000-000000000002",
          kind: "pick",
          picker: "repository",
          title: "Choose repository",
          detail: "Choose a location.",
        }}
        busy={false}
        error=""
        answer={async () => {}}
      />,
    );
    expect(repository).toContain("Choose repository");
    expect(repository).toContain("Selected folder");
    expect(repository).not.toContain("New folder");
    for (const gone of [
      "Workspace roots",
      "Manage roots",
      "Open folder",
      "Filter folders",
      "Show hidden folders",
      "Use current folder",
      "auto-approve",
    ])
      expect(html).not.toContain(gone);
  });
});
