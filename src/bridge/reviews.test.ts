import { describe, expect, it } from "vitest";
import { presentRevisions, revisionLabel } from "./reviews.js";

const full = (id: string, files: number, errors = 0) => ({
  id,
  files: Array.from({ length: files }, () => ({}) as never),
  errors: Array.from({ length: errors }, () => ({ runId: "worker", message: "Unreadable" })),
});
const summary = (id: string, fileCount?: number, incomplete?: boolean) => ({
  id,
  ...(fileCount === undefined ? {} : { fileCount }),
  ...(incomplete === undefined ? {} : { incomplete }),
});

describe("presentRevisions", () => {
  it("hides leading empty revisions and numbers only the ones shown", () => {
    expect(presentRevisions([full("a", 0), full("b", 0), full("c", 2), full("d", 1)])).toEqual([
      { id: "c", number: 1, reverted: false, latest: false },
      { id: "d", number: 2, reverted: false, latest: true },
    ]);
  });

  it("shows one empty revision after content as reverted and hides the empty ones after it", () => {
    expect(presentRevisions([full("a", 1), full("b", 0), full("c", 0), full("d", 0)])).toEqual([
      { id: "a", number: 1, reverted: false, latest: false },
      { id: "b", number: 2, reverted: true, latest: true },
    ]);
  });

  it("keeps error-only revisions, and an empty revision after one is reverted", () => {
    expect(presentRevisions([full("a", 0, 1), full("b", 0)])).toEqual([
      { id: "a", number: 1, reverted: false, latest: false },
      { id: "b", number: 2, reverted: true, latest: true },
    ]);
  });

  it("reads the summary rows lists already load, including ones without counts", () => {
    const shown = presentRevisions([
      summary("a"),
      summary("b", 0, false),
      summary("c", 0, true),
      summary("d", 3),
      summary("e", 0),
    ]);
    expect(shown.map(({ id, number, reverted }) => [id, number, reverted])).toEqual([
      ["c", 1, false],
      ["d", 2, false],
      ["e", 3, true],
    ]);
    expect(shown.filter((revision) => revision.latest).map((revision) => revision.id)).toEqual([
      "e",
    ]);
  });

  it("shows nothing while every revision is empty, and never more than are saved", () => {
    expect(presentRevisions([])).toEqual([]);
    expect(presentRevisions([full("a", 0), summary("b", 0)])).toEqual([]);
    const many = Array.from({ length: 150 }, (_, index) => full(`r${index}`, 1));
    const shown = presentRevisions(many);
    expect(shown).toHaveLength(150);
    expect(shown.at(-1)).toEqual({ id: "r149", number: 150, reverted: false, latest: true });
  });
});

describe("revisionLabel", () => {
  it("names the number, Latest and a revert in one visible and spoken label", () => {
    const [first, second] = presentRevisions([full("a", 1), full("b", 0)]);
    if (!first || !second) throw new Error("Expected two shown revisions");
    expect(revisionLabel("Snapshot", first)).toBe("Snapshot 1");
    expect(revisionLabel("Snapshot", second)).toBe("Snapshot 2, Latest, Changes reverted");
  });
});
