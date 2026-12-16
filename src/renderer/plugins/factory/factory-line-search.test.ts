import { expect, it } from "vitest";
import { lineSpecsMatching } from "./factory-line.js";

const rows = ["Add search to Specs", "Fix the Factory line", "Search results page"].map(
  (title) => ({ title }),
);
const titles = (query: string) => lineSpecsMatching(rows, query).map((row) => row.title);

it("keeps every spec while nothing is typed", () => {
  expect(titles("")).toHaveLength(3);
  expect(titles("   ")).toHaveLength(3);
});

it("keeps the specs whose title holds every word, in their order, whatever the case", () => {
  expect(titles("SEARCH")).toEqual(["Add search to Specs", "Search results page"]);
  expect(titles("specs  add")).toEqual(["Add search to Specs"]);
  expect(titles("fact")).toEqual(["Fix the Factory line"]);
  expect(titles("search factory")).toEqual([]);
});
