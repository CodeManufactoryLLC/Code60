import { Folder, FolderOpen } from "@carbon/icons-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, FileDirectory, FileSnapshot, Snapshot } from "../bridge/index.js";
import { type FileBrowser, FilesPage, fileTreeItems, useFiles } from "./files.js";
import type { ShownSnapshot } from "./shown-view.js";

const context = { project: "/project", root: "/project", directories: [""], preview: "a.ts" };
const files: FileSnapshot = {
  context,
  directories: [],
  preview: { path: "a.ts", text: "old file", size: 8, modifiedAt: null, error: null },
};
function Probe({
  snapshot,
  preview,
  active,
  capture,
}: {
  snapshot: ShownSnapshot;
  preview: string | null;
  active: boolean;
  capture(browser: FileBrowser): void;
}) {
  capture(useFiles({} as ApplicationClient, snapshot, active, preview));
  return null;
}
function read(current: FileSnapshot, preview: string | null, active = true, project = "/project") {
  let browser: FileBrowser | undefined;
  const snapshot = {
    database: "/db",
    directory: project,
    files: current,
    polling: { sources: [] },
  } as unknown as ShownSnapshot;
  renderToStaticMarkup(
    <Probe
      snapshot={snapshot}
      active={active}
      preview={preview}
      capture={(value) => {
        browser = value;
      }}
    />,
  );
  return browser;
}

describe("active file snapshots", () => {
  it("never presents an old tab's content while the next file is loading", () => {
    expect(read(files, "a.ts")?.files?.preview?.text).toBe("old file");
    expect(read(files, "b.ts")?.files).toBeNull();
    expect(read(files, null)?.files).toBeNull();
  });
  it("rejects late results from another project or an inactive panel", () => {
    expect(read(files, "a.ts", true, "/other-project")?.files).toBeNull();
    expect(read(files, "a.ts", false)?.files).toBeNull();
  });
  it("rejects results for a previous set of expanded directories", () => {
    expect(
      read({ ...files, context: { ...context, directories: ["", "src"] } }, "a.ts")?.files,
    ).toBeNull();
    const explorer = { ...files, context: { ...context, preview: null }, preview: null };
    expect(read(explorer, null)?.files).toBe(explorer);
  });
});

const listing = (
  path: string,
  entries: FileDirectory["entries"],
  extra: Partial<FileDirectory> = {},
): FileDirectory => ({ path, entries, error: null, truncated: false, ...extra });
const directories: FileDirectory[] = [
  listing("", [
    { path: "src", name: "src", kind: "directory" },
    { path: "docs", name: "docs", kind: "directory" },
    { path: ".env", name: ".env", kind: "file" },
    { path: "link", name: "link", kind: "symlink" },
    { path: "socket", name: "socket", kind: "other" },
    { path: "README.md", name: "README.md", kind: "file" },
  ]),
  listing("src", [{ path: "src/a.ts", name: "a.ts", kind: "file" }]),
];

describe("fileTreeItems", () => {
  it("lists folders on demand, hides dotfiles unless asked and disables links and other files", () => {
    const items = fileTreeItems(directories, new Set(["src", "docs"]), false);
    expect(items.map((item) => [item.label, item.branch, item.disabled, item.detail])).toEqual([
      ["src", true, undefined, undefined],
      ["docs", true, undefined, undefined],
      ["link", false, true, "Symbolic link"],
      ["socket", false, true, "Unsupported file"],
      ["README.md", false, undefined, undefined],
    ]);
    expect(items[0]?.children?.map((item) => item.id)).toEqual(["src/a.ts"]);
    expect(items[0]?.icon).toBe(FolderOpen);
    expect(items[1]?.children).toBeUndefined();
    expect(fileTreeItems(directories, new Set(), true).map((item) => item.label)).toContain(".env");
    expect(fileTreeItems(directories, new Set(), true)[0]?.icon).toBe(Folder);
    expect(fileTreeItems([], new Set(), false)).toEqual([]);
  });
});

describe("FilesPage", () => {
  const browser = (change: Partial<FileBrowser> = {}): FileBrowser => ({
    root: "/project",
    preview: null,
    selectedFile: "README.md",
    expanded: ["src", "docs"],
    setExpanded: vi.fn(),
    files: { directories, preview: null },
    directories,
    roots: [{ path: "/project", label: "Project: project" }],
    selectFile: vi.fn(),
    error: "",
    loading: false,
    workspace: "/db:/project",
    ...change,
  });
  const page = (value: FileBrowser) =>
    renderToStaticMarkup(
      <FilesPage
        browser={value}
        onOpenProject={vi.fn()}
        hidden={false}
        onHidden={vi.fn()}
        onOpenFile={vi.fn()}
      />,
    );

  it("renders the project tree in the compact Carbon tree with Loading and disabled rows", () => {
    const html = page(browser());
    expect(html).toContain('aria-label="Project files"');
    expect(html).toContain("cds--tree--xs");
    expect(html).toContain("code60-tree--scroll");
    expect(html).toContain("Loading…");
    expect(html).toContain('aria-label="link, Symbolic link"');
    expect(html).toContain("Unsupported file");
    expect(html).toContain('aria-selected="true"');
    expect(html).not.toContain(".env");
    expect(html).not.toContain("No files.");
  });

  it("shows listing problems, Loading files and No files", () => {
    const problems = page(
      browser({
        loading: true,
        directories: [
          listing("", [], { error: "Permission denied" }),
          listing("big", [], { truncated: true }),
        ],
      }),
    );
    expect(problems).toContain("Loading files…");
    expect(problems).toContain("/: Permission denied");
    expect(problems).toContain("big: Folder listing limit reached.");
    expect(page(browser({ directories: [listing("", [])] }))).toContain("No files.");
  });
});
