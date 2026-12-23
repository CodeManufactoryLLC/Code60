import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { type ChangeTotals, changesTagLabel } from "./changed-files.js";
import { ChangesTagButton, openChanges } from "./changes-tag.js";
import { emptyFileTabs, type FileTabAction, updateFileTabs } from "./file-tabs.js";

const totals = (extra: Partial<ChangeTotals> = {}): ChangeTotals => ({
  files: 5,
  additions: 120,
  deletions: 34,
  counted: true,
  uncountedFiles: 0,
  ...extra,
});

it("shows file count with green added and red removed totals, named for screen readers", () => {
  const html = renderToStaticMarkup(<ChangesTagButton totals={totals()} onOpen={() => {}} />);
  expect(html).toContain('class="chat-changes-tag"');
  expect(html).toContain('aria-label="View changes: 5 files, 120 lines added, 34 lines removed"');
  expect(html).toContain('<span class="chat-changes-tag-files">5 files</span>');
  expect(html).toContain('<span class="chat-changes-tag-added">+120</span>');
  expect(html).toContain('<span class="chat-changes-tag-removed">−34</span>');
  expect(html).toMatch(/<button[^>]*type="button"/);
  expect(html).not.toContain("not counted");
});

it("uses the singular for one file and one line", () => {
  const html = renderToStaticMarkup(
    <ChangesTagButton
      totals={totals({ files: 1, additions: 1, deletions: 1 })}
      onOpen={() => {}}
    />,
  );
  expect(html).toContain(">1 file</span>");
  expect(html).toContain('aria-label="View changes: 1 file, 1 line added, 1 line removed"');
});

it("counts files without line counts but leaves them out of the line totals", () => {
  const partial = totals({ files: 2, additions: 3, deletions: 0, uncountedFiles: 1 });
  expect(changesTagLabel(partial)).toBe(
    "View changes: 2 files, 3 lines added, 0 lines removed, line counts unavailable for 1 file",
  );
  const shown = renderToStaticMarkup(<ChangesTagButton totals={partial} onOpen={() => {}} />);
  expect(shown).toContain('<span class="chat-changes-tag-uncounted">1 file not counted</span>');
  const none = totals({ files: 1, additions: 0, deletions: 0, counted: false, uncountedFiles: 1 });
  const html = renderToStaticMarkup(<ChangesTagButton totals={none} onOpen={() => {}} />);
  expect(html).toContain(">1 file</span>");
  expect(html).not.toContain("chat-changes-tag-added");
  expect(html).toContain('aria-label="View changes: 1 file, line counts unavailable for 1 file"');
});

it("renders nothing when no file changed", () => {
  expect(
    renderToStaticMarkup(
      <ChangesTagButton
        totals={totals({ files: 0, additions: 0, deletions: 0 })}
        onOpen={() => {}}
      />,
    ),
  ).toBe("");
});

it("opens the Changes tab on click", () => {
  const onOpen = vi.fn();
  const tree = ChangesTagButton({ totals: totals(), onOpen }) as ReactElement<{
    children: ReactElement<{ onClick(): void }>;
  }>;
  tree.props.children.props.onClick();
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it("selects or adds the Changes tab and opens the sidebar", () => {
  let tabs = updateFileTabs(emptyFileTabs(), { type: "explorer" });
  const setOpen = vi.fn();
  const act = (action: FileTabAction) => {
    tabs = updateFileTabs(tabs, action);
  };
  openChanges(act, setOpen);
  expect(tabs.entries.find((tab) => tab.id === tabs.active)?.kind).toBe("changes");
  expect(setOpen).toHaveBeenCalledWith(true);
  // A second click reselects the same tab rather than adding another.
  act({ type: "explorer" });
  openChanges(act, setOpen);
  expect(tabs.entries.filter((tab) => tab.kind === "changes")).toHaveLength(1);
  expect(tabs.entries.find((tab) => tab.id === tabs.active)?.kind).toBe("changes");
});
