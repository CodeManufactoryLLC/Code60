import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SnapshotPicker } from "./review-flow.js";
import { shownReviewSnapshots } from "./review-snapshots.js";

it("numbers only visible snapshots and shows one revert after a change or error", () => {
  const entries = [
    { id: "first", fileCount: 0 },
    { id: "files", fileCount: 3 },
    { id: "cleared", fileCount: 0 },
    { id: "again", fileCount: 0 },
    { id: "error", fileCount: 0, incomplete: true },
    { id: "fixed", fileCount: 0 },
    { id: "trailing", fileCount: 0 },
  ];
  for (const entry of entries)
    Object.defineProperty(entry, "files", {
      get() {
        throw new Error("Loaded revision details");
      },
    });
  const snapshots = shownReviewSnapshots(entries);
  expect(snapshots).toEqual([
    { id: "files", label: "Snapshot 1" },
    { id: "cleared", label: "Snapshot 2 · Changes reverted" },
    { id: "error", label: "Snapshot 3" },
    { id: "fixed", label: "Snapshot 4 · Changes reverted · Latest" },
  ]);
  const html = renderToStaticMarkup(
    <SnapshotPicker snapshots={snapshots} value="fixed" select={vi.fn()} />,
  );
  for (const { label } of snapshots) expect(html).toContain(`>${label}</option>`);
  expect(html).toContain('value="fixed" selected=""');
  expect(html).not.toContain("trailing");
});

it("leaves no empty selector and keeps old records without counts reachable", () => {
  const snapshots = shownReviewSnapshots([{ id: "empty", fileCount: 0 }]);
  const html = renderToStaticMarkup(
    <SnapshotPicker snapshots={snapshots} value="" select={vi.fn()} />,
  );
  expect(html).toContain('role="status">No changes yet.');
  expect(html).not.toContain("<select");
  expect(shownReviewSnapshots([{ id: "unknown" }])).toEqual([
    { id: "unknown", label: "Snapshot 1 · Latest" },
  ]);
});
