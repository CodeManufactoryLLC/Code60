import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SEARCH_SCOPES,
  type ProjectSearchQuery,
  parseProjectSearchOpen,
  parseProjectSearchPage,
  parseProjectSearchQuery,
} from "../bridge/index.js";
import { hostPlatform } from "../platform/index.js";
import { type GlobalEvidenceReader, ProjectSearch } from "./project-search.js";
import type { SearchEvidenceReader } from "./project-search-reader.js";
import { sqliteAvailable } from "./projects.js";

let root: string;
let service: ProjectSearch;
const request = (extra: Partial<ProjectSearchQuery> = {}): ProjectSearchQuery => ({
  requestId: randomUUID(),
  databaseEpoch: 1,
  query: "needle",
  scopes: [...DEFAULT_SEARCH_SCOPES],
  sort: "relevance",
  ...extra,
});
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "c60-search-test-")));
  service = new ProjectSearch(root);
});
afterEach(async () => {
  await service.cancel();
  await rm(root, { recursive: true, force: true });
});
async function project(name: string) {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  return { path, openedAt: "2026-01-01", id: `id-${path}` };
}
const reader: SearchEvidenceReader = async (_project, _query, _files, _signal, add) => {
  add({
    id: "same-run",
    kind: "message",
    title: "Message / fake / run",
    text: "needle in this project",
    runId: "same-run",
    eventIndex: 0,
    at: "2026-01-01",
  });
  add({
    id: "file:README.md",
    kind: "file",
    title: "README.md",
    path: "README.md",
    text: "needle file",
    at: "",
  });
};

describe.skipIf(!sqliteAvailable())("database-wide project search", () => {
  it("includes >200 projects, qualifies duplicate IDs/names and pages an immutable result set", async () => {
    const projects = await Promise.all(Array.from({ length: 205 }, (_, i) => project(`${i}/same`)));
    const input = request({ scopes: ["conversations"] });
    const page = await service.search(input, projects, reader, () => true);
    expect(page.total).toBe(205);
    expect(page.results).toHaveLength(50);
    expect(new Set(page.results.map((r) => r.id)).size).toBe(50);
    expect(page.results.every((r) => r.project?.name === r.project?.path)).toBe(true);
    const pages = [page];
    for (let next = page.nextCursor; next; next = pages.at(-1)?.nextCursor ?? null)
      pages.push(service.page(input, input, next));
    expect(pages.map((entry) => entry.results.length)).toEqual([50, 50, 50, 50, 5]);
    const all = pages.flatMap((entry) => entry.results);
    expect(new Set(all.map((r) => r.project?.path)).size).toBe(205);
    expect(new Set(all.map((r) => r.id)).size).toBe(205);
    expect(service.page(input, input, page.nextCursor ?? undefined)).toEqual(pages[1]);
    expect(() =>
      service.page(input, { scopes: ["files"], sort: "relevance" }, page.nextCursor ?? undefined),
    ).toThrow("cursor");
    expect(
      (await readdir(root)).filter((n) => n.startsWith("code60-project-search-")),
    ).toHaveLength(1);
    const temp = (await readdir(root)).find((n) => n.startsWith("code60-project-search-"));
    // Windows keeps access in lists, not mode bits: there the host port judges the same privacy.
    if (process.platform === "win32")
      expect(
        hostPlatform().ownerOnly(
          join(root, temp ?? "", "results.sqlite"),
          await lstat(join(root, temp ?? "", "results.sqlite")),
        ),
      ).toBe(true);
    else expect((await lstat(join(root, temp ?? "", "results.sqlite"))).mode & 0o777).toBe(0o600);
    await service.cancel(input);
    expect((await readdir(root)).filter((n) => n.startsWith("code60-project-search-"))).toEqual([]);
  });

  it("ranks globally, supports newest/type filters, limits evidence and returns captured source ownership", async () => {
    const a = await project("a");
    const b = await project("b");
    const input = request({ query: "needle", scopes: ["conversations"] });
    const read: SearchEvidenceReader = async (path, _q, _f, _s, add) => {
      for (let i = 0; i < 30; i++)
        add({
          id: `run-${i}:0`,
          runId: `run-${i}`,
          eventIndex: 0,
          kind: "message",
          title: path === a.path ? "needle title" : "other",
          text: `needle ${"large ".repeat(1000)}`,
          at: path === a.path ? "2025-01-01" : "2026-01-01",
        });
    };
    const page = await service.search(input, [b, a], read, () => true);
    expect(page.results[0]?.project?.path).toBe(a.path);
    expect(service.evidence(input).sources).toHaveLength(20);
    expect(service.evidence(input).sources.every((s) => s.text.length <= 4000)).toBe(true);
    const result = page.results[0];
    if (!result) throw new Error("Missing source");
    const { conversation, ...source } = result;
    expect(conversation).toMatchObject({ title: "needle title", matchCount: 1 });
    expect(await service.source(input, source.id)).toEqual(source);
    await expect(service.source(input, "a".repeat(64))).rejects.toThrow("Unknown");
    expect(() => service.page(input, input, randomUUID())).toThrow("cursor");
    await service.cancel({ requestId: randomUUID(), databaseEpoch: 1 });
    expect(service.page(input, input).total).toBe(60);
    const newest = request({ scopes: ["conversations"], sort: "newest" });
    expect((await service.search(newest, [a, b], read, () => true)).results[0]?.project?.path).toBe(
      b.path,
    );
    expect(() => service.page(input, input)).toThrow(/current/);
  });

  it("uses bounded context for natural-language questions and keeps partial results usable", async () => {
    const a = await project("a");
    const missing = { path: join(root, "missing"), openedAt: "", id: "id-missing" };
    const input = request({ query: "What is the purpose?" });
    const read: SearchEvidenceReader = async (_p, _q, _f, _s, add, issue) => {
      issue("One transcript is corrupt");
      add({
        id: "file:README.md",
        kind: "file",
        path: "README.md",
        title: "README.md",
        text: "This app builds palettes",
        at: "",
      });
    };
    const page = await service.search(input, [missing, a], read, () => true);
    expect(page.total).toBe(0);
    expect(page.partial).toBe(true);
    expect(page.warnings).toHaveLength(2);
    expect(service.evidence(input).sources[0]).toMatchObject({
      kind: "file",
      project: { path: a.path },
    });
    const identity = request({ query: "a", scopes: ["projects"] });
    expect((await service.search(identity, [a], reader, () => true)).results[0]?.kind).toBe(
      "project",
    );
  });

  it("collapses conversations, leaves thinking out of the default types, matches question keywords and adds help and memories", async () => {
    const a = await project("a");
    const read: SearchEvidenceReader = async (_p, _q, _f, _s, add) => {
      add({
        id: "r1",
        kind: "run",
        runId: "r1",
        title: "Fix the gateway",
        text: "",
        at: "2026-02-01",
      });
      for (const [index, kind] of (["prompt", "message", "thought", "message"] as const).entries())
        add({
          id: `r1:${index}`,
          kind,
          runId: "r1",
          eventIndex: index,
          title: `${kind} / r1`,
          text: `the gateway provider connection ${index}`,
          at: "2026-02-01",
        });
    };
    const global: GlobalEvidenceReader = async (_q, _s, add, issue) => {
      add({
        id: "help:providers",
        kind: "help",
        title: "Providers",
        text: "Connect a provider",
        at: "",
        label: "Sidebar",
      });
      add({
        id: "memory:1",
        kind: "memory",
        title: "Gateway",
        text: "Provider needs a restart",
        at: "2026-01-01",
        label: "Project memory",
      });
      issue("Memories could not be searched");
    };
    const input = request({ query: "how do I connect a provider?" });
    const page = await service.search(input, [a], read, () => true, global);
    expect(page.scopes).toEqual(DEFAULT_SEARCH_SCOPES);
    expect(page.total).toBe(2);
    expect(page.counts).toEqual({
      conversations: 1,
      memories: 0,
      files: 0,
      help: 1,
      projects: 0,
      thinking: 1,
    });
    expect(page.warnings).toContain("Memories could not be searched.");
    const conversation = page.results.find((r) => r.conversation);
    expect(conversation?.conversation).toMatchObject({ title: "Fix the gateway", matchCount: 3 });
    expect(conversation?.conversation?.matches.map((m) => m.eventIndex)).toEqual([0, 1, 3]);
    expect(page.results.find((r) => r.kind === "help")).toMatchObject({
      project: null,
      label: "Sidebar",
      ref: "help:providers",
    });
    const thinking = service.page(input, { scopes: ["thinking"], sort: "relevance" });
    expect(thinking.results[0]?.conversation?.matches.map((m) => m.kind)).toEqual(["thought"]);
    // The conversation matches in Conversations and in Thinking: together it is one row, counted
    // once, never the sum of the two types' counts.
    const both = service.page(input, { scopes: ["conversations", "thinking"], sort: "relevance" });
    expect(both.total).toBe(1);
    expect(both.results).toHaveLength(1);
    expect(both.results[0]?.conversation).toMatchObject({ matchCount: 4 });
    expect(both.results[0]?.conversation?.matches.map((m) => m.kind)).toEqual([
      "prompt",
      "message",
      "thought",
      "message",
    ]);
    const every = service.page(input, {
      scopes: ["thinking", "projects", "help", "files", "memories", "conversations"],
      sort: "relevance",
    });
    expect(every.total).toBe(2);
    expect(every.results.filter((r) => r.conversation)).toHaveLength(1);
    expect(every.results.filter((r) => r.kind === "help")).toHaveLength(1);
    expect(Object.values(every.counts).reduce((sum, n) => sum + n, 0)).toBe(3);
    // The selection comes back in list order, whatever order it was checked in.
    expect(every.scopes).toEqual([
      "conversations",
      "memories",
      "files",
      "help",
      "projects",
      "thinking",
    ]);
    // Nothing selected matches no rows and is not an error.
    expect(service.page(input, { scopes: [], sort: "relevance" })).toMatchObject({
      scopes: [],
      results: [],
      total: 0,
      nextCursor: null,
      counts: page.counts,
    });
    const restart = request({ query: "restart" });
    const memories = await service.search(restart, [a], read, () => true, global);
    expect(memories.results.map((r) => r.kind)).toEqual(["memory"]);
    await expect(service.source(restart, memories.results[0]?.id ?? "")).rejects.toThrow(
      "without a project",
    );
  });

  it("pages a combined selection as one sorted list with no repeated row, keyed by selection and sort", async () => {
    const projects = await Promise.all(Array.from({ length: 40 }, (_, i) => project(`p-${i}`)));
    const read: SearchEvidenceReader = async (path, _q, _f, _s, add) => {
      const index = Number(path.split("-").at(-1));
      const at = new Date(Date.UTC(2026, 0, 1 + index)).toISOString();
      for (const [eventIndex, kind] of (["message", "thought"] as const).entries())
        add({
          id: `run:${eventIndex}`,
          kind,
          runId: "run",
          eventIndex,
          title: `${kind} / run`,
          text: "needle",
          at,
        });
      add({ id: "file:a.md", kind: "file", title: "a.md", path: "a.md", text: "needle", at });
    };
    const input = request({ scopes: ["files", "conversations", "thinking"], sort: "newest" });
    const first = await service.search(input, projects, read, () => true);
    expect(first.scopes).toEqual(["conversations", "files", "thinking"]);
    expect(first.counts).toMatchObject({ conversations: 40, files: 40, thinking: 40 });
    // 40 conversations (each also matching in Thinking) and 40 files: 80 rows, not 120.
    expect(first.total).toBe(80);
    expect(first.results).toHaveLength(50);
    const view = { scopes: input.scopes, sort: input.sort };
    // Another order of the same checked types continues the same list.
    const second = service.page(
      input,
      { scopes: ["thinking", "conversations", "files"], sort: "newest" },
      first.nextCursor ?? undefined,
    );
    expect(second.results).toHaveLength(30);
    expect(second.nextCursor).toBeNull();
    const rows = [...first.results, ...second.results];
    expect(new Set(rows.map((row) => row.id)).size).toBe(80);
    expect(rows.filter((row) => row.conversation)).toHaveLength(40);
    expect(rows.filter((row) => row.kind === "file")).toHaveLength(40);
    // One list in sort order across the types, not a section per type.
    const times = rows.map((row) => Date.parse(row.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(first.results.some((row) => row.kind === "file")).toBe(true);
    expect(first.results.some((row) => row.conversation)).toBe(true);
    expect(service.page(input, view, first.nextCursor ?? undefined)).toEqual(second);
    // A cursor belongs to its selection and sort.
    for (const other of [
      { scopes: ["conversations", "files"], sort: "newest" },
      { scopes: [], sort: "newest" },
      { ...view, sort: "relevance" },
    ] as const)
      expect(() =>
        service.page(
          input,
          { scopes: [...other.scopes], sort: other.sort },
          first.nextCursor ?? "",
        ),
      ).toThrow("cursor");
  });

  it("refuses stale database/membership and replaced directory identities", async () => {
    const a = await project("a");
    let current = true;
    const input = request();
    const page = await service.search(input, [a], reader, () => current);
    await rename(a.path, `${a.path}-old`);
    await mkdir(a.path);
    await expect(service.source(input, page.results[0]?.id ?? "")).rejects.toThrow(
      "directory changed",
    );
    current = false;
    expect(() => service.page(input, input)).toThrow(/current/);
    expect(() => service.evidence(input)).toThrow(/current/);
    await service.cancel();
    expect(() => service.page(input, input)).toThrow("expired");
    await expect(service.search(request(), [a], reader, () => false)).rejects.toThrow(
      /database changed/,
    );
  });

  it("bounds reads at four, aborts replacement/cancellation and cleans private results", async () => {
    const projects = await Promise.all(Array.from({ length: 8 }, (_, i) => project(`p-${i}`)));
    let active = 0;
    let maximum = 0;
    const blocked: SearchEvidenceReader = async (_p, _q, _f, signal) => {
      active++;
      maximum = Math.max(maximum, active);
      try {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          if (signal.aborted) reject(signal.reason);
        });
      } finally {
        active--;
      }
    };
    const input = request();
    const pending = service.search(input, projects, blocked, () => true);
    const rejected = expect(pending).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(active).toBe(4));
    const replacement = request();
    expect((await service.search(replacement, projects, reader, () => true)).total).toBe(16);
    await rejected;
    expect(maximum).toBe(4);
    expect(active).toBe(0);
    const next = request();
    const waiting = service.search(next, projects, blocked, () => true);
    const cancelled = expect(waiting).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(active).toBe(4));
    await service.cancel(next);
    await cancelled;
    expect((await readdir(root)).filter((n) => n.startsWith("code60-project-search-"))).toEqual([]);
  });
});

it("validates narrow database-scoped query/page/source requests without paths or raw evidence", () => {
  const input = request();
  expect(parseProjectSearchQuery(input)).toEqual(input);
  for (const extra of [
    { directory: "/tmp" },
    { sources: [] },
    { databaseEpoch: -1 },
    { scopes: ["invalid"] },
    { scopes: ["all"] },
    { scopes: "help" },
    { scope: "help" },
    { scopes: Array.from({ length: 7 }, () => "help") },
    { kind: "all" },
    { query: "" },
    { query: "x".repeat(2049) },
  ])
    expect(() => parseProjectSearchQuery({ ...input, ...extra })).toThrow();
  const view = { requestId: input.requestId, databaseEpoch: 1, scopes: ["help"], sort: "newest" };
  expect(parseProjectSearchPage(view)).toEqual(view);
  // A selection is read in list order with no repeats; nothing selected is allowed.
  expect(
    parseProjectSearchPage({ ...view, scopes: ["thinking", "help", "thinking", "files"] }).scopes,
  ).toEqual(["files", "help", "thinking"]);
  expect(parseProjectSearchPage({ ...view, scopes: [] }).scopes).toEqual([]);
  expect(() => parseProjectSearchPage({ ...view, scopes: undefined })).toThrow();
  expect(() => parseProjectSearchPage({ ...view, cursor: "offset:100" })).toThrow();
  expect(() =>
    parseProjectSearchOpen({ requestId: input.requestId, databaseEpoch: 1, sourceId: "../other" }),
  ).toThrow();
});
