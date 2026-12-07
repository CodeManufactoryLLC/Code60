import { describe, expect, it } from "vitest";
import type { ProjectSearchResult } from "../bridge/index.js";
import {
  citationSelection,
  matchRole,
  previewMatches,
  type SearchResult,
  scopeLabels,
  searchContext,
  searchDestination,
  sourceResult,
  summaryParts,
  summarySources,
} from "./search.js";

const row = (id: number, text = "The parser is fixed."): SearchResult => ({
  id: `run:${id}`,
  kind: "message",
  title: "Parser",
  text,
  at: "",
  runId: "run",
  eventIndex: id,
});
describe("overview evidence and references", () => {
  it("retains submitted order, source addresses and at most twenty excerpts", () => {
    const sources = summarySources(
      Array.from({ length: 25 }, (_, i) => row(i)),
      "parser",
    );
    expect(sources).toHaveLength(20);
    expect(sources[19]).toMatchObject({ id: "run:19", runId: "run", eventIndex: 19 });
  });
  it("bounds multiline excerpts around a match far into a large transcript", () => {
    const text = `${"before\n".repeat(3000)}MATCH\nEvidence after the match.\n${"after\n".repeat(3000)}`;
    const source = summarySources([row(0, text)], "match")[0];
    expect(source?.text.length).toBeLessThanOrEqual(4000);
    expect(source?.text).toContain("MATCH\nEvidence after the match.");
    expect(summarySources([row(1, "short")], "short")[0]?.text).toBe("short");
  });
  it("retrieves saved context for natural-language questions without literal all-word matches", () => {
    expect(
      searchContext(
        [row(0, "An accessible palette editor.")],
        "What is this project about?",
        "all",
      ),
    ).toHaveLength(1);
    expect(searchContext([row(0)], "What is this project about?", "thought")).toEqual([]);
    const file = {
      id: "file:README.md",
      kind: "file" as const,
      path: "README.md",
      title: "README.md",
      text: "Project description",
    };
    expect(sourceResult(file)).toMatchObject({ kind: "file", path: "README.md", at: "" });
    expect(summarySources([sourceResult(file)], "project")).toEqual([]);
  });
  it("creates only local in-range references and leaves HTML, URLs and malformed references literal", () => {
    expect(summaryParts("A [1] and [2]. [0] [03] [21] <script> https://example.com", 2)).toEqual([
      { text: "A " },
      { text: "[1]", source: 0, start: 2 },
      { text: " and " },
      { text: "[2]", source: 1, start: 10 },
      { text: ". [0] [03] [21] <script> https://example.com" },
    ]);
    expect(summaryParts("[999999999999999999999]", 20)).toEqual([
      { text: "[999999999999999999999]" },
    ]);
  });
});

const source = (id: string, extra: Partial<ProjectSearchResult> = {}): ProjectSearchResult => ({
  id,
  kind: "message",
  title: id,
  text: "",
  at: "",
  project: null,
  ...extra,
});
describe("search results, preview and destinations", () => {
  it("previews a conversation's matches and finds citations inside them", () => {
    const conversation = source("c", {
      conversation: {
        title: "Fix it",
        matchCount: 2,
        matches: [source("m1", { kind: "prompt" }), source("m2")],
      },
    });
    const results = [source("file", { kind: "file" }), conversation];
    expect(previewMatches(conversation).map((match) => match.id)).toEqual(["m1", "m2"]);
    expect(previewMatches(results[0] as ProjectSearchResult)).toEqual([results[0]]);
    expect(citationSelection(results, "m2")).toEqual({ index: 1, match: 1 });
    expect(citationSelection(results, "file")).toEqual({ index: 0, match: 0 });
    expect(citationSelection(results, "c")).toEqual({ index: 1, match: 0 });
    expect(citationSelection(results, "missing")).toBeNull();
    expect(
      ["prompt", "message", "thought", "run", "file"].map((kind) =>
        matchRole({ kind: kind as ProjectSearchResult["kind"] }),
      ),
    ).toEqual(["You", "Agent", "Thinking", "Session", ""]);
    expect(scopeLabels.thinking).toBe("Thinking");
  });
  it("opens help on its page or Settings section and memories on Memories", () => {
    expect(searchDestination({ ref: "help:search" })).toEqual({ type: "page", page: "search" });
    expect(searchDestination({ ref: "help:memory" })).toEqual({ type: "page", page: "memories" });
    expect(searchDestination({ ref: "help:orchestration-permissions" })).toEqual({
      type: "settings",
      section: "auto-approve",
    });
    expect(searchDestination({ ref: "help:page-navigation" })).toBeNull();
    expect(searchDestination({ ref: "memory:abc" })).toEqual({ type: "page", page: "memories" });
    expect(searchDestination({ ref: "other:abc" })).toBeNull();
    expect(searchDestination({})).toEqual({ type: "source" });
  });
});

describe("question highlighting", () => {
  it("highlights a question's meaningful words, not its stop words", async () => {
    const { highlights, searchExcerpt } = await import("./search.js");
    expect(
      highlights("Add a provider in Integrations", "how do I add a provider?")
        .filter((part) => part.match)
        .map((part) => part.text),
    ).toEqual(["Add", "provider"]);
    expect(searchExcerpt("intro\nthe provider list", "what is the provider?")).toBe(
      "the provider list",
    );
  });
});
