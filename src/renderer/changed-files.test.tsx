import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Review, ReviewFile, ReviewRead, ReviewSummary } from "../bridge/index.js";
import {
  type ChangedFileRow,
  ChangedFilesStore,
  ChangedFilesStores,
  changedFileLabel,
  changedFileRows,
  changeSources,
  changeTotals,
  conversationReviews,
  pathParts,
} from "./changed-files.js";
import { ChangedFileList } from "./changed-files-view.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const file = (runId: string, path: string, counts?: [number, number]): ReviewFile => ({
  key: `${runId}:${path}`,
  runId,
  path,
  oldPath: path,
  status: "modified",
  fingerprint: "f",
  ...(counts ? { additions: counts[0], deletions: counts[1] } : { lineCountsUnavailable: true }),
});
const review = (n: number, title: string, files: ReviewFile[]): Review => ({
  version: 1,
  format: 1,
  id: id(n),
  project: "/project",
  title,
  originChatId: "chat",
  chatId: "chat",
  turn: 1,
  workers: [
    { runId: "worker-a", label: "Claude" },
    { runId: "worker-b", label: "Codex" },
  ],
  revisions: [
    { id: id(100 + n), at: "2026-12-01T00:00:00Z", files: [], errors: [] },
    { id: id(200 + n), at: "2026-12-02T00:00:00Z", files, errors: [] },
  ],
  comments: [],
  submissions: [],
  reviewed: {},
});
const summary = (value: Review, fileCount?: number): ReviewSummary => ({
  id: value.id,
  version: value.version,
  project: value.project,
  title: value.title,
  chatId: value.chatId,
  originChatId: value.originChatId,
  turn: value.turn,
  workers: value.workers,
  submissions: [],
  revisions: value.revisions.map((revision, index) => ({
    id: revision.id,
    at: revision.at,
    fileCount:
      index === value.revisions.length - 1 && fileCount !== undefined
        ? fileCount
        : new Set(revision.files.map((file) => file.path)).size,
  })),
});

it("reads only each review's latest revision and skips empty ones", () => {
  const first = review(1, "First", [file("worker-a", "a.ts", [1, 0])]);
  const sources = changeSources([summary(first), summary(review(2, "Empty", []), 0)]);
  expect(sources.map((source) => [source.summary.id, source.revisionId])).toEqual([
    [first.id, id(201)],
  ]);
  expect(changeSources([{ ...summary(first), revisions: [] }])).toEqual([]);
});

it("groups files by path, sums line counts and keeps each worker's version distinct", () => {
  const rows = changedFileRows([
    {
      review: review(1, "Task one", [
        file("worker-a", "src/b.ts", [3, 1]),
        file("worker-b", "src/b.ts", [2, 0]),
        file("worker-a", "README.md", [1, 1]),
      ]),
      revisionId: id(201),
    },
    {
      review: review(2, "Task two", [file("worker-a", "src/b.ts"), file("worker-b", "img.png")]),
      revisionId: id(202),
    },
    { review: review(3, "Gone", [file("worker-a", "x")]), revisionId: id(999) },
  ]);
  expect(rows.map((row) => row.path)).toEqual(["img.png", "README.md", "src/b.ts"]);
  const shared = rows[2];
  expect(shared).toMatchObject({ additions: 5, deletions: 1, uncounted: 1 });
  expect(shared?.changes.map((change) => change.worker)).toEqual(["Claude", "Codex", "Claude"]);
  expect(new Set(shared?.changes.map((change) => change.id)).size).toBe(3);
  expect(changedFileLabel(shared as ChangedFileRow)).toBe(
    "src/b.ts, 5 lines added, 1 line removed, line counts unavailable",
  );
  expect(changedFileLabel(rows[0] as ChangedFileRow)).toBe("img.png, line counts unavailable");
  expect(changedFileLabel(rows[1] as ChangedFileRow)).toBe(
    "README.md, 1 line added, 1 line removed",
  );
  expect(pathParts("src/renderer/a.ts")).toEqual({ directory: "src/renderer/", name: "a.ts" });
  expect(pathParts("a.ts")).toEqual({ directory: "", name: "a.ts" });
});

it("marks an exploratory worker's version as never merged", () => {
  const exploratory = { ...review(4, "Try it", [file("worker-a", "src/c.ts", [1, 0])]) };
  exploratory.exploratory = true;
  const [row] = changedFileRows([{ review: exploratory, revisionId: id(204) }]);
  expect(row?.changes.map((change) => change.worker)).toEqual([
    "Claude (exploratory, never merged)",
  ]);
});

it("renders one collapsed one-line row per file and mounts the diff only when opened", () => {
  const rows = changedFileRows([
    {
      review: review(1, "Task", [
        file("worker-a", "src/a.ts", [12, 4]),
        file("worker-a", "bin.dat"),
        file("worker-b", "src/a.ts", [1, 0]),
      ]),
      revisionId: id(201),
    },
  ]);
  const renderChange = vi.fn((_change, shared: boolean) => (
    <div className="diff-stub">{String(shared)}</div>
  ));
  const render = (open: string[]) =>
    renderToStaticMarkup(
      <ChangedFileList
        rows={rows}
        open={new Set(open)}
        loading={false}
        errors={[]}
        onToggle={() => {}}
        onRetry={() => {}}
        renderChange={renderChange}
      />,
    );
  const closed = render([]);
  expect(closed.match(/class="cds--accordion__item[^"]*changed-file"/g)).toHaveLength(2);
  expect(closed).toContain('aria-label="src/a.ts, 13 lines added, 4 lines removed"');
  expect(closed).toContain('<span class="changed-file-directory">src/</span>');
  expect(closed).toContain('<span class="changed-file-added">+13</span>');
  expect(closed).toContain('<span class="changed-file-removed">−4</span>');
  expect(closed).not.toContain("No line counts");
  expect(closed).toContain('aria-expanded="false"');
  expect(closed).not.toContain("diff-stub");
  expect(renderChange).not.toHaveBeenCalled();
  const opened = render(["src/a.ts"]);
  expect(opened).toContain('aria-expanded="true"');
  expect(opened.match(/class="diff-stub">true</g)).toHaveLength(2);
  expect(renderChange).toHaveBeenCalledTimes(2);
});

it("shows loading, empty and retryable error states", () => {
  const render = (loading: boolean, errors: string[]) =>
    renderToStaticMarkup(
      <ChangedFileList
        rows={[]}
        open={new Set()}
        loading={loading}
        errors={errors}
        onToggle={() => {}}
        onRetry={() => {}}
        renderChange={() => null}
      />,
    );
  expect(render(true, [])).toContain("Loading changes…");
  expect(render(true, [])).not.toContain("No changes yet.");
  expect(render(false, [])).toContain("No changes yet.");
  const failed = render(false, ["Denied", "Denied"]);
  expect(failed).not.toContain("Some changes could not be read.");
  expect(failed.match(/Denied/g)).toHaveLength(1);
  expect(failed).toContain("Retry");
  expect(failed).not.toContain("No changes yet.");
});

it("reads sources a few at a time, drops unwanted results and retries failures", async () => {
  const reviews = [1, 2, 3].map((n) => review(n, `Task ${n}`, [file("worker-a", `f${n}`, [1, 0])]));
  const pending: { request: ReviewRead; resolve(value: Review): void; reject(e: Error): void }[] =
    [];
  const readReview = vi.fn(
    (request: ReviewRead) =>
      new Promise<Review>((resolve, reject) => pending.push({ request, resolve, reject })),
  );
  const store = new ChangedFilesStore({ readReview }, 2);
  const listener = vi.fn();
  store.subscribe(listener);
  const sources = changeSources(
    reviews.map((value) => ({ ...summary(value), projectId: id(9), databaseEpoch: 4 })),
  );
  store.sync("/project", sources);
  store.sync("/project", sources);
  expect(readReview).toHaveBeenCalledTimes(2);
  expect(readReview.mock.calls[0]?.[0]).toMatchObject({
    project: "/project",
    projectId: id(9),
    databaseEpoch: 4,
    reviewId: id(1),
    revisionId: id(201),
  });
  pending[0]?.resolve(reviews[0] as Review);
  await vi.waitFor(() => expect(readReview).toHaveBeenCalledTimes(3));
  store.sync("/project", sources.slice(0, 2));
  pending[1]?.reject(new Error("Denied"));
  pending[2]?.resolve(reviews[2] as Review);
  await vi.waitFor(() => expect(store.snapshot().entries.size).toBe(2));
  await vi.waitFor(() =>
    expect([...store.snapshot().entries.values()].some((entry) => "error" in entry)).toBe(true),
  );
  const entries = store.snapshot().entries;
  expect([...entries.keys()]).toEqual([sources[0]?.key, sources[1]?.key]);
  expect(entries.get(sources[1]?.key ?? "")).toEqual({ error: "Denied." });
  store.retry();
  expect(readReview).toHaveBeenCalledTimes(4);
  pending[3]?.resolve(reviews[1] as Review);
  await vi.waitFor(() =>
    expect(store.snapshot().entries.get(sources[1]?.key ?? "")).toEqual({ review: reviews[1] }),
  );
  store.toggle("f1", true);
  expect(store.snapshot().open).toEqual(new Set(["f1"]));
  store.toggle("f1", false);
  expect(store.snapshot().open.size).toBe(0);
  expect(listener).toHaveBeenCalled();
  store.dispose();
  listener.mockClear();
  store.toggle("f1", true);
  store.sync("/project", sources);
  expect(listener).not.toHaveBeenCalled();
  expect(readReview).toHaveBeenCalledTimes(4);
});

it("omits project identity when a summary has none", () => {
  const readReview = vi.fn(() => new Promise<Review>(() => {}));
  const store = new ChangedFilesStore({ readReview });
  store.sync("", changeSources([summary(review(1, "Task", [file("worker-a", "a.ts", [1, 0])]))]));
  const request = readReview.mock.calls[0] as unknown as [ReviewRead];
  expect(request[0].project).toBe("/project");
  expect(request[0]).not.toHaveProperty("projectId");
});

it("totals the Changes tab rows: unique paths, summed lines, uncounted files without lines", () => {
  const rows = changedFileRows([
    {
      review: review(1, "Task one", [
        file("worker-a", "src/b.ts", [3, 1]),
        file("worker-b", "src/b.ts", [2, 0]),
        file("worker-a", "README.md", [1, 1]),
      ]),
      revisionId: id(201),
    },
    {
      review: review(2, "Task two", [file("worker-a", "src/b.ts"), file("worker-b", "img.png")]),
      revisionId: id(202),
    },
  ]);
  expect(changeTotals(rows)).toEqual({
    files: 3,
    additions: 6,
    deletions: 2,
    counted: true,
    uncountedFiles: 2,
  });
  expect(changeTotals(rows.filter((row) => row.path === "img.png"))).toEqual({
    files: 1,
    additions: 0,
    deletions: 0,
    counted: false,
    uncountedFiles: 1,
  });
  expect(changeTotals([])).toMatchObject({ files: 0, counted: false });
});

it("totals only the shown conversation's changes, its workers' reviews included", () => {
  const owned = (n: number, title: string, chatId: string | null, files: ReviewFile[]) => ({
    ...review(n, title, files),
    originChatId: chatId,
    chatId,
  });
  const reviews = [
    owned(1, "Chat A request", "chat-a", [file("worker-a", "src/a.ts", [4, 1])]),
    // A worker's review records the chat that dispatched it.
    owned(2, "Chat A worker", "chat-a", [file("worker-b", "src/b.ts", [2, 0])]),
    owned(3, "Chat B request", "chat-b", [file("worker-a", "src/c.ts", [10, 3])]),
    owned(4, "Waiting to reconnect", null, [file("worker-a", "src/d.ts", [1, 1])]),
  ];
  const totalsFor = (shown: { relay: boolean; chatId: string | undefined }) => {
    const sources = changeSources(
      conversationReviews(
        reviews.map((value) => summary(value)),
        shown,
      ),
    );
    return changeTotals(
      changedFileRows(
        sources.map((source) => ({
          review: reviews.find((value) => value.id === source.summary.id) as Review,
          revisionId: source.revisionId,
        })),
      ),
    );
  };
  expect(totalsFor({ relay: false, chatId: "chat-a" })).toMatchObject({
    files: 2,
    additions: 6,
    deletions: 1,
  });
  expect(totalsFor({ relay: false, chatId: "chat-b" })).toMatchObject({
    files: 1,
    additions: 10,
    deletions: 3,
  });
  // A chat that has not started has no changes, not the project's.
  expect(totalsFor({ relay: false, chatId: undefined })).toMatchObject({ files: 0 });
  // A relay chat browsing project files keeps the whole project.
  expect(totalsFor({ relay: true, chatId: "relay-run" })).toMatchObject({ files: 4 });
});

it("keeps one store per retained session panel and disposes the rest", () => {
  const readReview = vi.fn(() => new Promise<Review>(() => {}));
  const stores = new ChangedFilesStores({ readReview });
  const first = stores.get("chat-a");
  expect(stores.get("chat-a")).toBe(first);
  const second = stores.get("chat-b");
  expect(second).not.toBe(first);
  stores.retain(["chat-b"]);
  const sources = changeSources([summary(review(1, "Task", []))]);
  first.sync("/project", sources);
  expect(readReview).not.toHaveBeenCalled();
  expect(stores.get("chat-a")).not.toBe(first);
  stores.dispose();
  second.sync("/project", sources);
  stores.get("chat-c").sync("/project", sources);
  expect(readReview).not.toHaveBeenCalled();
});
