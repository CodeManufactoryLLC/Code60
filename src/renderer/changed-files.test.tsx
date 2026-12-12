import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  ApplicationClient,
  Review,
  ReviewFile,
  ReviewRead,
  ReviewSummary,
} from "../bridge/index.js";
import {
  type ChangedFileRow,
  ChangedFilesStore,
  ChangedFilesStores,
  changedFileLabel,
  changedFileRows,
  changeSources,
  changesReviews,
  changeTotals,
  pathParts,
  useChangesReviews,
} from "./changed-files.js";
import { ChangedFileList, ChangedFiles } from "./changed-files-view.js";
import { ChangesTag } from "./changes-tag.js";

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
    ...(index === value.revisions.length - 1 && fileCount !== undefined ? { fileCount } : {}),
  })),
});

it("reads only each review's latest revision and skips empty ones", () => {
  const first = review(1, "First", []);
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
  expect(closed).toContain("No line counts");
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
  expect(failed).toContain("Some changes could not be read.");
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
  store.sync("", changeSources([summary(review(1, "Task", []))]));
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

/** Renders the ids `useChangesReviews` returns, so the hook runs inside a component. */
function ChangesIds({
  reviews,
  chat,
  workerId,
}: {
  reviews: readonly ReviewSummary[];
  chat: Parameters<typeof changesReviews>[1];
  workerId?: string;
}) {
  return (
    <>
      {useChangesReviews(reviews, chat, workerId)
        .map((value) => value.id)
        .join(",")}
    </>
  );
}

describe("conversation scope", () => {
  // Chat A owns its own review and a worker it dispatched; chat B owns one review; one review
  // lost its chat. Each touches different files.
  const owned = (n: number, chatId: string | null, files: ReviewFile[]): Review => ({
    ...review(n, `Task ${n}`, files),
    chatId,
  });
  const reviews = [
    owned(1, "chat-a", [file("orchestrator-a", "src/a.ts", [10, 2])]),
    owned(2, "chat-a", [file("worker-a", "src/worker.ts", [5, 1])]),
    owned(3, "chat-b", [file("orchestrator-b", "src/b.ts", [1, 7])]),
    owned(4, null, [file("worker-b", "src/orphan.ts", [100, 100])]),
  ];
  const all = reviews.map((value) => summary(value));
  const chatA = { kind: "project", run: { id: "chat-a" } };
  const chatB = { kind: "project", run: { id: "chat-b" } };
  async function loaded() {
    const store = new ChangedFilesStore({
      readReview: async (request: ReviewRead) =>
        reviews.find((value) => value.id === request.reviewId) as Review,
    });
    store.sync("/project", changeSources(all));
    await vi.waitFor(() =>
      expect([...store.snapshot().entries.values()].filter((e) => "review" in e)).toHaveLength(4),
    );
    return store;
  }
  const tag = (store: ChangedFilesStore, scoped: readonly ReviewSummary[]) =>
    renderToStaticMarkup(
      <ChangesTag store={store} reviews={scoped} project="/project" active onOpen={() => {}} />,
    );
  const tab = (store: ChangedFilesStore, scoped: readonly ReviewSummary[]) =>
    renderToStaticMarkup(
      <ChangedFiles
        api={{} as ApplicationClient}
        store={store}
        reviews={scoped}
        project="/project"
        active
      />,
    );
  const paths = (html: string) =>
    [...html.matchAll(/class="changed-file-path" title="([^"]+)"/g)].map((match) => match[1]);

  it("shows each chat only its own files and line totals", async () => {
    const store = await loaded();
    expect(tag(store, changesReviews(all, chatA, undefined))).toContain(
      'aria-label="View changes: 2 files, 15 lines added, 3 lines removed"',
    );
    expect(tag(store, changesReviews(all, chatB, undefined))).toContain(
      'aria-label="View changes: 1 file, 1 line added, 7 lines removed"',
    );
  });

  it("keeps the changes tag and the Changes tab in agreement within a chat", async () => {
    const store = await loaded();
    const scopedA = changesReviews(all, chatA, undefined);
    expect(tag(store, scopedA)).toContain(">2 files</span>");
    expect(paths(tab(store, scopedA))).toEqual(["src/a.ts", "src/worker.ts"]);
    const scopedB = changesReviews(all, chatB, undefined);
    expect(tag(store, scopedB)).toContain(">1 file</span>");
    expect(paths(tab(store, scopedB))).toEqual(["src/b.ts"]);
  });

  it("counts a dispatched worker's review only in the chat that owns it", () => {
    expect(changesReviews(all, chatA, undefined).map((value) => value.id)).toContain(id(2));
    expect(changesReviews(all, chatB, undefined).map((value) => value.id)).not.toContain(id(2));
  });

  it("shows a review without an owning chat in no chat", async () => {
    const store = await loaded();
    for (const chat of [chatA, chatB, { run: null }, undefined]) {
      const scoped = changesReviews(all, chat, undefined);
      expect(scoped.map((value) => value.id)).not.toContain(id(4));
      expect(paths(tab(store, scoped))).not.toContain("src/orphan.ts");
    }
    expect(changesReviews(all, { run: null }, undefined)).toEqual([]);
  });

  it("scopes the workspace's list through the hook", () => {
    expect(renderToStaticMarkup(<ChangesIds reviews={all} chat={chatB} />)).toBe(id(3));
    expect(renderToStaticMarkup(<ChangesIds reviews={all} chat={{ run: null }} />)).toBe("");
    expect(
      renderToStaticMarkup(<ChangesIds reviews={all} chat={chatA} workerId="worker-a" />),
    ).toBe(all.map((value) => value.id).join(","));
  });

  it("leaves worker and relay views with the whole list", () => {
    expect(changesReviews(all, chatA, "worker-a")).toBe(all);
    expect(changesReviews(all, { kind: "relay", run: { id: "chat-a" } }, undefined)).toBe(all);
  });
});
