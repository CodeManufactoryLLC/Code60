import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ReviewStore, reviewSources } from "../src/application/reviews.js";
import { REVIEW_FORMAT, reviewSchema } from "../src/bridge/index.js";
import { VERSIONED_SURFACES } from "../src/contracts/versions.js";

let root: string;
let store: ReviewStore;
const project = "/project";
const runId = "worker";
const sources = [{ runId, base: "a".repeat(40), commit: "b".repeat(40) }];
const outcomes = [{ runId, status: "finished" as const }];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-review-format-"));
  store = await ReviewStore.open(root, project);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function fixture(format: number, count: number) {
  return {
    format,
    version: 7,
    project,
    id: randomUUID(),
    title: "Saved review",
    originChatId: "chat",
    chatId: "chat",
    turn: 1,
    workers: [{ runId, label: "Worker" }],
    revisions: Array.from({ length: count }, () => ({
      id: randomUUID(),
      at: "2026-12-01T00:00:00Z",
      files: [],
      errors: [],
      sources,
      outcomes,
    })),
    comments: [],
    submissions: [],
    reviewed: {},
  };
}

it.each([0, 100])(
  "leaves format 1 with %i revisions unchanged until its next save",
  async (count) => {
    const saved = fixture(1, count);
    const path = join(store.root, `${saved.id}.json`);
    const bytes = JSON.stringify(saved, null, 2);
    await writeFile(path, bytes);
    store = await ReviewStore.open(root, project);
    expect(store.get(saved.id)).toEqual(saved);
    expect(await readFile(path, "utf8")).toBe(bytes);
    expect(await readdir(store.root)).toEqual([`${saved.id}.json`]);
    expect(reviewSources(store.get(saved.id))).toEqual(count ? sources : undefined);

    await store.fail(saved.id, "Interrupted");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      ...saved,
      format: REVIEW_FORMAT,
      version: 8,
      error: "Interrupted",
    });
    expect(JSON.parse(await readFile(join(store.root, `${saved.id}.v1`), "utf8"))).toEqual(saved);
    store = await ReviewStore.open(root, project);
    await store.capture(saved.id, [{ runId, error: "Missing checkout" }], [], outcomes);
    const reopened = (await ReviewStore.open(root, project)).get(saved.id);
    expect(reopened.revisions).toHaveLength(count + 1);
    expect(reopened.revisions.slice(0, count)).toEqual(saved.revisions);
    expect(reopened.latestCapture).toEqual({ sources: [], outcomes });
    expect(reopened.error).toBeUndefined();
  },
);

it("registers the format used for new reviews and reads 150 revisions in format 2", async () => {
  expect(VERSIONED_SURFACES.find(({ id }) => id === "review-store")).toMatchObject({
    kind: "store",
    scheme: "format",
    sources: [
      { file: "src/bridge/reviews.ts", marker: "REVIEW_FORMAT" },
      { file: "src/application/reviews.ts", marker: "format: REVIEW_FORMAT" },
    ],
  });
  expect(REVIEW_FORMAT).toBe(2);
  const created = await store.create("chat", 1, "New");
  expect(created.format).toBe(REVIEW_FORMAT);
  const saved = { ...fixture(2, 150), latestCapture: { sources, outcomes } };
  await writeFile(join(store.root, `${saved.id}.json`), JSON.stringify(saved));
  store = await ReviewStore.open(root, project);
  expect(store.get(saved.id)).toEqual(saved);
  expect(store.get(created.id)).toEqual(created);
});

it("rejects unsupported formats and malformed captures without modifying the store", async () => {
  const legacy = fixture(1, 101);
  const current = fixture(2, 0);
  for (const value of [
    legacy,
    { ...current, format: 1, latestCapture: { sources, outcomes } },
    { ...current, unexpected: true },
    { ...current, latestCapture: { sources, outcomes, unexpected: true } },
    { ...current, latestCapture: { sources: [{ runId, base: "x", commit: "y" }], outcomes } },
    { ...current, latestCapture: { sources, outcomes: [{ runId, status: "invalid" }] } },
    { ...current, latestCapture: { sources: Array(101).fill(sources[0]), outcomes } },
  ])
    expect(reviewSchema.safeParse(value, { jitless: true }).success).toBe(false);
  const path = join(store.root, `${current.id}.json`);
  const future = JSON.stringify({ ...current, format: 3 });
  await writeFile(path, future);
  await expect(ReviewStore.open(root, project)).rejects.toThrow(
    /format 3.*newer version of Code60.*Update Code60.*format 2/,
  );
  expect(await readFile(path, "utf8")).toBe(future);
});
