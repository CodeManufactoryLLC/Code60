import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WorkerSlotsSnapshot } from "../bridge/index.js";
import {
  formatSpan,
  LiveWorkerSlots,
  readWorkerSlotsOnRevision,
  WorkerSlotsSection,
  workerSlotsView,
} from "./worker-slots.js";

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const snapshot = (overrides: Partial<WorkerSlotsSnapshot> = {}): WorkerSlotsSnapshot => ({
  at: new Date(NOW).toISOString(),
  totalLiveWorkers: 4,
  scheduledJobs: { waiting: null },
  note: "",
  owners: [
    {
      kind: "batch",
      name: "Batch",
      campaign: null,
      project: "shop",
      used: 2,
      limit: 2,
      lastRefusal: null,
      holders: [
        {
          name: "nova",
          provider: "codex",
          status: "running",
          holdsSlot: true,
          heldSince: ago(65),
          waiting: null,
        },
        {
          name: "orbit",
          provider: "codex",
          status: "running",
          holdsSlot: true,
          heldSince: ago(65),
          waiting: null,
        },
        {
          name: null,
          provider: "codex",
          status: "queued",
          holdsSlot: false,
          heldSince: null,
          waiting: "batch_slots_full",
        },
      ],
    },
    {
      kind: "project_chat",
      name: "Fix login",
      campaign: null,
      project: "shop",
      used: 1,
      limit: 4,
      lastRefusal: { at: ago(3), reason: "owner_slots_full" },
      holders: [
        {
          name: "Reviewer",
          provider: "claude",
          status: "idle",
          holdsSlot: true,
          heldSince: ago(12),
          waiting: null,
        },
        {
          name: "lumen",
          provider: "claude",
          status: "paused",
          holdsSlot: false,
          heldSince: ago(20),
          waiting: "paused_by_user",
        },
      ],
    },
    {
      kind: "relay",
      name: "Relay",
      campaign: null,
      project: null,
      used: 1,
      limit: 4,
      // Older than ten minutes: no longer shown.
      lastRefusal: { at: ago(11), reason: "host_stopping" },
      holders: [
        {
          name: "atlas",
          provider: "claude",
          status: "preparing",
          holdsSlot: true,
          heldSince: ago(0.5),
          waiting: "preparing_baseline",
        },
      ],
    },
    {
      kind: "assistant",
      name: "Researcher",
      campaign: "Launch",
      project: null,
      used: 0,
      limit: 4,
      lastRefusal: { at: ago(9), reason: "host_stopping" },
      holders: [],
    },
  ],
  ...overrides,
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

describe("Worker slots section (#923 R7)", () => {
  it("lists owners Relay first, each with used of its own limit, kind and project", () => {
    const view = workerSlotsView(snapshot(), NOW);
    expect(view.owners.map((owner) => [owner.kind, owner.name, owner.used, owner.limit])).toEqual([
      ["relay", "Relay", 1, 4],
      ["assistant", "Researcher", 0, 4],
      ["project_chat", "Fix login", 1, 4],
      ["batch", "Batch", 2, 2],
    ]);
    const html = text(renderToStaticMarkup(<WorkerSlotsSection snapshot={snapshot()} now={NOW} />));
    expect(html).toContain("Worker slots");
    expect(html).toContain("Fix login Chat shop 1 / 4");
    expect(html).toContain("Batch Batch shop 2 / 2");
    expect(html).toContain("Researcher Custom Assistant 0 / 4");
  });

  it("labels the live worker count as a total, never as a limit", () => {
    const html = text(renderToStaticMarkup(<WorkerSlotsSection snapshot={snapshot()} now={NOW} />));
    expect(html).toContain("Total live workers: 4");
    expect(html).not.toMatch(/4 \/ 4 total|limit: 4|of 4 total/i);
  });

  it("shows each holder's name, provider, status and how long it has held its slot", () => {
    const html = text(renderToStaticMarkup(<WorkerSlotsSection snapshot={snapshot()} now={NOW} />));
    expect(html).toContain("nova codex Running 1 h 5 min");
    expect(html).toContain("Reviewer claude Idle 12 min");
    expect(html).toContain("atlas claude Preparing Capturing the base commit Under 1 min");
    // Paused and queued workers hold no slot, so no time is shown for them.
    expect(html).toContain("lumen claude Paused Paused by you");
    expect(html).not.toContain("Paused by you 20 min");
  });

  it("says why a waiting worker waits, in plain words", () => {
    const html = text(renderToStaticMarkup(<WorkerSlotsSection snapshot={snapshot()} now={NOW} />));
    expect(html).toContain("Unnamed codex Queued Waiting for a free batch slot");
    expect(html).not.toContain("batch_slots_full");
    expect(html).not.toContain("paused_by_user");
  });

  it("shows an owner's last refusal for ten minutes, then drops it", () => {
    const html = text(renderToStaticMarkup(<WorkerSlotsSection snapshot={snapshot()} now={NOW} />));
    expect(html).toContain("1 / 4 Refused 3 min ago: all its slots were in use");
    expect(html).toContain("Refused 9 min ago: Code60 was stopping");
    // Relay's refusal is eleven minutes old.
    expect(html).not.toContain("Refused 11 min ago");
    // A minute later the assistant has no workers and no recent refusal, so it leaves.
    const later = workerSlotsView(snapshot(), NOW + 60_000);
    expect(later.owners.map((owner) => owner.name)).toEqual(["Relay", "Fix login", "Batch"]);
  });

  it("shows Heartbeat holding scheduled jobs back for low disk", () => {
    const html = text(
      renderToStaticMarkup(
        <WorkerSlotsSection
          snapshot={snapshot({ scheduledJobs: { waiting: "low_disk" } })}
          now={NOW}
        />,
      ),
    );
    expect(html).toContain("Scheduled jobs are held back: disk space is low.");
  });

  it("shows one quiet line when no owner holds workers", () => {
    const markup = renderToStaticMarkup(
      <WorkerSlotsSection snapshot={snapshot({ owners: [], totalLiveWorkers: 0 })} now={NOW} />,
    );
    expect(text(markup)).toBe("Worker slots No worker holds a slot.");
    expect(markup).not.toContain("cds--structured-list");
    // Nothing at all before the first read.
    expect(renderToStaticMarkup(<WorkerSlotsSection snapshot={null} now={NOW} />)).toBe("");
    expect(renderToStaticMarkup(<LiveWorkerSlots read={undefined} revision={1} visible />)).toBe(
      "",
    );
  });

  it("measures ages from the snapshot's own time when the local clock lags behind it", () => {
    const html = text(
      renderToStaticMarkup(<WorkerSlotsSection snapshot={snapshot()} now={NOW - 90_000} />),
    );
    expect(html).toContain("Refused 3 min ago: all its slots were in use");
    expect(html).toContain("Reviewer claude Idle 12 min");
  });

  it("formats spans in minutes and hours", () => {
    expect(formatSpan(-5)).toBe("Under 1 min");
    expect(formatSpan(59_999)).toBe("Under 1 min");
    expect(formatSpan(4 * 60_000)).toBe("4 min");
    expect(formatSpan(120 * 60_000)).toBe("2 h");
    expect(formatSpan(125 * 60_000)).toBe("2 h 5 min");
  });
});

describe("readWorkerSlotsOnRevision (#923 R7 live updates)", () => {
  it("reads once per revision, folds revisions that arrive mid-read into one more read", async () => {
    const reads: ((value: WorkerSlotsSnapshot) => void)[] = [];
    const read = vi.fn(() => new Promise<WorkerSlotsSnapshot>((resolve) => reads.push(resolve)));
    const shown: number[] = [];
    const reader = readWorkerSlotsOnRevision(read, (value) => shown.push(value.totalLiveWorkers));
    reader.revision();
    reader.revision();
    reader.revision();
    expect(read).toHaveBeenCalledTimes(1);
    reads[0]?.(snapshot({ totalLiveWorkers: 1 }));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    reads[1]?.(snapshot({ totalLiveWorkers: 2 }));
    await vi.waitFor(() => expect(shown).toEqual([1, 2]));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps the last snapshot when a read fails, and shows nothing after it stops", async () => {
    const reads: { resolve(value: WorkerSlotsSnapshot): void; reject(error: Error): void }[] = [];
    const read = vi.fn(
      () => new Promise<WorkerSlotsSnapshot>((resolve, reject) => reads.push({ resolve, reject })),
    );
    const shown: number[] = [];
    const reader = readWorkerSlotsOnRevision(read, (value) => shown.push(value.totalLiveWorkers));
    reader.revision();
    reads[0]?.resolve(snapshot({ totalLiveWorkers: 3 }));
    await vi.waitFor(() => expect(shown).toEqual([3]));
    reader.revision();
    reads[1]?.reject(new Error("offline"));
    // The failed read settles before the next revision starts a fresh one.
    await vi.waitFor(() => {
      reader.revision();
      expect(read).toHaveBeenCalledTimes(3);
    });
    reader.stop();
    reads[2]?.resolve(snapshot({ totalLiveWorkers: 5 }));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(shown).toEqual([3]);
  });
});
