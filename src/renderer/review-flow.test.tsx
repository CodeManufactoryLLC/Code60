import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { presentRevisions } from "../bridge/index.js";
import { SnapshotSelect, snapshotSelection } from "./review-flow.js";

it("lists only shown snapshots, numbered as shown, with Latest and a revert named in the option", () => {
  const shown = presentRevisions([
    { id: "empty", fileCount: 0 },
    { id: "files", fileCount: 2 },
    { id: "failed", fileCount: 0, incomplete: true },
    { id: "reverted", fileCount: 0 },
    { id: "hidden", fileCount: 0 },
  ]);
  const html = renderToStaticMarkup(
    <SnapshotSelect shown={shown} value="reverted" onSelect={vi.fn()} />,
  );
  const options = [...html.matchAll(/<option value="([^"]+)"[^>]*>([^<]*)<\/option>/g)].map(
    ([, id, label]) => [id, label],
  );
  expect(options).toEqual([
    ["files", "Snapshot 1"],
    ["failed", "Snapshot 2"],
    ["reverted", "Snapshot 3, Latest, Changes reverted"],
  ]);
  expect(html).not.toContain("No changes yet.");
});

it("shows No changes yet. instead of a selector while every snapshot is empty", () => {
  const html = renderToStaticMarkup(
    <SnapshotSelect
      shown={presentRevisions([{ id: "a", fileCount: 0 }])}
      value=""
      onSelect={vi.fn()}
    />,
  );
  expect(html).toContain("No changes yet.");
  expect(html).not.toContain("<select");
});

it("keeps a shown selection and moves a stale or hidden one to the newest shown snapshot", () => {
  const shown = presentRevisions([
    { id: "hidden", fileCount: 0 },
    { id: "older", fileCount: 1 },
    { id: "newer", fileCount: 2 },
  ]);
  expect(snapshotSelection(shown, "older")).toBe("older");
  expect(snapshotSelection(shown, "")).toBe("newer");
  expect(snapshotSelection(shown, "hidden")).toBe("newer");
  expect(snapshotSelection(shown, "gone")).toBe("newer");
  expect(snapshotSelection([], "older")).toBe("");
});
