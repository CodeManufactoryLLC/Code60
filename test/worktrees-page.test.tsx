import { describe, expect, it, vi } from "vitest";
import { DataTable } from "../src/renderer/data-table.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { PageTitle } from "../src/renderer/page-title.js";
import { ALL_PROJECTS } from "../src/renderer/plugins/index.js";
import { defaultTextStyles } from "../src/renderer/typography.js";
import { WorktreesPage, type WorktreesView } from "../src/renderer/worktrees.js";
import { elements } from "./support/hook-harness.js";

type Node = ReturnType<typeof elements>[number];
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

const empty: WorktreesView = {
  projects: [],
  filter: ALL_PROJECTS,
  loaded: 0,
  rows: [],
  pending: [],
  plain: [],
};

function render(view: Partial<WorktreesView>) {
  const tree = elements(
    WorktreesPage({
      view: { ...empty, ...view },
      workspace: "/data/default.sqlite",
      lines: { horizontal: true, vertical: false, heading: true },
      density: "medium",
      fit: true,
      textStyles: defaultTextStyles,
      onFilter: vi.fn(),
      onActions: vi.fn(),
    }),
  );
  const notes = tree.filter((node) => node.type === "p").map(text);
  const has = (type: unknown) => tree.some((node) => node.type === type);
  return { tree, notes, has };
}

const row = {
  id: "/repos/alpha",
  path: "/repos/alpha",
  branch: "main",
  head: "abc",
  createdAt: null,
  sizeBytes: null,
  project: "alpha",
  owner: "runtime-a",
  repository: "alpha",
} as unknown as WorktreesView["rows"][number];

describe("Worktrees page", () => {
  it("asks for a project when none is loaded", () => {
    const page = render({});
    expect(page.notes).toEqual(["Open a project to view its worktrees."]);
    expect([page.has(PageTitle), page.has(DataTable)]).toEqual([true, false]);
  });

  it("asks for nothing before the app's state arrives", () => {
    const page = render({ waiting: true });
    expect(page.notes).toEqual([]);
    expect(page.has(DataTable)).toBe(false);
  });

  it("names projects still being read and those that are not Git repositories", () => {
    const page = render({ loaded: 3, pending: ["beta"], plain: ["gamma"], rows: [row] });
    expect(page.notes).toEqual([
      "Loading beta…",
      "Not Git repositories, so they have no worktrees: gamma.",
    ]);
    expect([page.has(PageTitle), page.has(DataTable)]).toEqual([false, true]);
  });

  it("speaks of the one project in view, and shows its poll error", () => {
    const page = render({
      filter: "stored-a",
      loaded: 1,
      plain: ["alpha"],
      error: "Could not read the worktrees of alpha. git failed",
    });
    expect(page.notes).toEqual(["This project is not a Git repository."]);
    expect(page.tree.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not read the worktrees of alpha. git failed",
    );
    expect(render({ loaded: 1, pending: ["alpha"] }).notes).toEqual(["Loading…"]);
  });

  it("shows an empty table when the projects in view have no worktrees", () => {
    const page = render({ loaded: 2, plain: ["gamma"] });
    expect(page.notes).toEqual([
      "Not Git repositories, so they have no worktrees: gamma.",
      "No worktrees were found.",
    ]);
    expect(page.has(DataTable)).toBe(true);
  });
});
