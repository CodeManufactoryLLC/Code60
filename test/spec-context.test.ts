import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  parseAddSpecContext,
  parseRefreshSpecContext,
  parseRemoveSpecContext,
  parseUpdateSpecContext,
  SPEC_LIMITS,
  type SpecContextChanges,
  type SpecContextItem,
  type SpecContextItemInput,
  type SpecContextKind,
  specContextItemSchema,
  specContextItemSize,
  specContextProblems,
  specSchema,
} from "../src/bridge/index.js";
import { specSummarySchema } from "../src/contracts/index.js";

const at = "2026-12-13T00:00:00.000Z";
const oldSpec = {
  id: randomUUID(),
  title: "Inbox",
  intent: "Show waiting runs.",
  requirements: [],
  design: null,
  plan: null,
  steps: {
    intent: { status: "draft" },
    requirements: { status: "empty" },
    design: { status: "empty" },
    plan: { status: "empty" },
  },
  revision: 1,
  createdAt: at,
  updatedAt: at,
};
const note = (text: string): SpecContextItem => ({
  id: randomUUID(),
  kind: "note",
  title: "Background",
  text,
  addedAt: at,
  updatedAt: at,
});
const file = (path: string, text = "export {};"): SpecContextItem => ({
  id: randomUUID(),
  kind: "file",
  path,
  text,
  copiedAt: at,
  addedAt: at,
});
const link = (url: string): SpecContextItem => ({
  id: randomUUID(),
  kind: "link",
  url,
  addedAt: at,
});
const identity = { projectId: randomUUID(), databaseEpoch: 1, id: randomUUID(), revision: 2 };

describe("spec context", () => {
  it("reads a spec saved before context existed as having none", () => {
    expect(specSchema.parse(oldSpec).context).toEqual([]);
  });

  it("keeps notes, files and links", () => {
    const context = [
      note("Use the run events."),
      file("src/core/runs.ts"),
      link("https://example.com/a"),
    ];
    expect(specSchema.parse({ ...oldSpec, context }).context).toEqual(context);
  });

  it("gives each limit its own message", () => {
    expect(specContextProblems([])).toBeUndefined();
    expect(specContextProblems([note("a"), link("https://example.com")])).toBeUndefined();
    expect(
      specContextProblems(Array.from({ length: SPEC_LIMITS.contextItems + 1 }, () => note("a"))),
    ).toBe("A spec can have at most 20 context items");
    expect(specContextProblems([file("big.txt", "x".repeat(34_120))])).toBe(
      "This file is 34,120 characters; one item can be at most 20,000",
    );
    expect(specContextProblems([note("x".repeat(20_001))])).toBe(
      "This note is 20,001 characters; one item can be at most 20,000",
    );
    const full = Array.from({ length: 5 }, () => note("x".repeat(20_000)));
    expect(specContextProblems(full)).toBeUndefined();
    expect(specContextProblems([...full, file("a.md", "x".repeat(4_500))])).toBe(
      "The spec's context would be 104,500 characters; the total can be at most 100,000",
    );
  });

  it("counts only note and file text toward the limits", () => {
    const kinds: SpecContextKind[] = ["note", "file", "link"];
    expect(kinds.map((kind) => specContextItemSize({ kind, text: "ab" }))).toEqual([2, 2, 0]);
    expect(specContextItemSize(link("https://example.com"))).toBe(0);
    expect(specContextItemSize(note("abc"))).toBe(3);
  });

  it("refuses a spec whose context breaks a limit or repeats an id", () => {
    const tooMany = Array.from({ length: 21 }, () => note("a"));
    expect(() => specSchema.parse({ ...oldSpec, context: tooMany })).toThrow(
      "at most 20 context items",
    );
    const total = Array.from({ length: 6 }, () => note("x".repeat(20_000)));
    expect(() => specSchema.parse({ ...oldSpec, context: total })).toThrow(
      "can be at most 100,000",
    );
    const item = note("a");
    expect(() => specSchema.parse({ ...oldSpec, context: [item, item] })).toThrow(
      "Each context item id must be unique",
    );
  });

  it.each([
    "ftp://example.com/file",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "example.com",
    " https://example.com",
    "",
  ])("refuses the link %j", (url) => {
    expect(specContextItemSchema.safeParse(link(url)).success).toBe(false);
  });

  it("accepts http and https links", () => {
    for (const url of ["http://localhost:3000/x", "https://example.com/a?b=c#d"])
      expect(specContextItemSchema.safeParse(link(url)).success).toBe(true);
  });

  it.each([
    "/etc/passwd",
    "\\\\server\\share",
    "C:\\Windows\\win.ini",
    "c:file",
    "../secret",
    "src/../../secret",
    "src\\..\\secret",
    "..",
    "",
    "a\nb",
  ])("refuses the path %j", (path) => {
    expect(specContextItemSchema.safeParse(file(path)).success).toBe(false);
  });

  it("accepts paths inside the project", () => {
    for (const path of ["README.md", "src/core/runs.ts", ".github/CODEOWNERS", "a..b/c"])
      expect(specContextItemSchema.safeParse(file(path)).success).toBe(true);
  });

  it("counts context items in a summary", () => {
    const spec = specSchema.parse({ ...oldSpec, context: [note("a")] });
    const summary = {
      id: spec.id,
      title: spec.title,
      steps: spec.steps,
      revision: spec.revision,
      updatedAt: spec.updatedAt,
      contextItems: spec.context.length,
    };
    expect(specSummarySchema.parse(summary).contextItems).toBe(1);
    expect(specSummarySchema.safeParse({ ...summary, contextItems: -1 }).success).toBe(false);
  });
});

describe("spec context requests", () => {
  it("parses an added note, file and link", () => {
    const items: SpecContextItemInput[] = [
      { kind: "note", title: "Why", text: "Because." },
      { kind: "file", path: "docs/a.md" },
      { kind: "link", url: "https://example.com", label: "Example" },
      { kind: "link", url: "https://example.com" },
    ];
    for (const item of items) expect(parseAddSpecContext({ ...identity, item }).item).toEqual(item);
  });

  it("refuses an added item the person cannot add", () => {
    for (const item of [
      { kind: "file", path: "/etc/passwd" },
      { kind: "file", path: "a.md", text: "forged" },
      { kind: "link", url: "ftp://example.com" },
      { kind: "note", title: "Big", text: "x".repeat(SPEC_LIMITS.contextItem + 1) },
      { kind: "note", id: randomUUID(), title: "Why", text: "" },
    ])
      expect(() => parseAddSpecContext({ ...identity, item })).toThrow();
    expect(() =>
      parseAddSpecContext({
        projectId: identity.projectId,
        databaseEpoch: 1,
        id: identity.id,
        item: { kind: "note", title: "a", text: "" },
      }),
    ).toThrow();
  });

  it("parses changes to a note or a link, and refuses empty or file changes", () => {
    const itemId = randomUUID();
    expect(
      parseUpdateSpecContext({ ...identity, itemId, changes: { kind: "note", text: "New" } })
        .changes,
    ).toEqual({ kind: "note", text: "New" } satisfies SpecContextChanges);
    expect(
      parseUpdateSpecContext({ ...identity, itemId, changes: { kind: "link", label: null } })
        .changes,
    ).toEqual({ kind: "link", label: null });
    for (const changes of [
      { kind: "note" },
      { kind: "link" },
      { kind: "file", path: "a.md" },
      { kind: "link", url: "javascript:x" },
    ])
      expect(() => parseUpdateSpecContext({ ...identity, itemId, changes })).toThrow();
  });

  it("parses refresh and remove with an item id", () => {
    const itemId = randomUUID();
    expect(parseRefreshSpecContext({ ...identity, itemId }).itemId).toBe(itemId);
    expect(parseRemoveSpecContext({ ...identity, itemId }).itemId).toBe(itemId);
    expect(() => parseRemoveSpecContext({ ...identity, itemId: "x" })).toThrow();
    expect(() => parseRefreshSpecContext({ ...identity })).toThrow();
  });
});
