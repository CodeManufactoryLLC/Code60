import { describe, expect, it } from "vitest";
import {
  type DesktopRun,
  type DetailFrame,
  encodeDetailRead,
  encodeDetailUpdate,
  encodeSnapshotRead,
  encodeSnapshotUpdate,
  expandDetail,
  expandSnapshot,
  type RunDeltaBase,
  RunDeltaEncoder,
  type Snapshot,
} from "./index.js";

const run = (id: string, turns = 0, relay = false): DesktopRun =>
  ({
    agentAlive: false,
    record: { id, agent: "claude", status: "ended", firstPrompt: "", turns },
    ...(relay ? { relay: { conversationId: "c", generation: 1, targetId: "t" } } : {}),
  }) as unknown as DesktopRun;

interface Project {
  id: string;
  runs: DesktopRun[];
}
/** The app summary the controller would publish with `selected` open in front. */
const summary = (selected: Project, others: Project[] = [], relay: DesktopRun[] = []): Snapshot =>
  ({
    revision: 1,
    projectInstanceId: selected.id,
    runs: [...selected.runs, ...relay],
    openProjects: [selected, ...others].map((project) => ({
      id: project.id,
      path: `/${project.id}`,
      active: false,
      chatIds: [],
      workerIds: project.runs.map((entry) => entry.record.id),
      ...(project === selected ? {} : { workerSummaries: project.runs }),
    })),
  }) as unknown as Snapshot;

const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A page: it applies what it can and reports what it could not. */
class Receiver {
  base: RunDeltaBase | undefined;
  snapshot: Snapshot | undefined;
  accept(frame: Snapshot): "applied" | "stale" | "gap" {
    const result = expandSnapshot(this.base, wire(frame));
    if (typeof result === "string") return result;
    this.base = result.base;
    this.snapshot = result.snapshot;
    return "applied";
  }
}

const encoder = (budget = 1_000_000) => new RunDeltaEncoder("encoder", budget);
const patchOf = (frame: Snapshot) => {
  if (!frame.runDelta || !("from" in frame.runDelta)) throw new Error("Expected a patch");
  return frame.runDelta;
};

describe("run-list patches", () => {
  it("sends one changed record instead of the project's history", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: Array.from({ length: 500 }, (_, i) => run(`run-${i}`)) };
    const first = summary(a);
    expect(page.accept(encodeSnapshotRead(sender, first))).toBe("applied");
    expect(page.snapshot).toEqual(first);

    a.runs[7] = run("run-7", 3);
    const second = summary(a);
    const frame = encodeSnapshotUpdate(sender, second);
    expect(frame.runs).toEqual([]);
    expect(patchOf(frame).changed.map(([, entry]) => entry.record.id)).toEqual(["run-7"]);
    expect(patchOf(frame).order).toEqual({});
    expect(JSON.stringify(frame).length).toBeLessThan(2_000);
    expect(page.accept(frame)).toBe("applied");
    expect(page.snapshot).toEqual(second);
  });

  it("keeps the array of a list nothing changed in", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1"), run("a2")] };
    const b = { id: "b", runs: [run("b1")] };
    page.accept(encodeSnapshotRead(sender, summary(a, [b])));
    page.accept(encodeSnapshotUpdate(sender, summary(a, [b])));
    const before = page.snapshot;
    a.runs[0] = run("a1", 1);
    page.accept(encodeSnapshotUpdate(sender, summary(a, [b])));
    expect(page.snapshot?.runs).not.toBe(before?.runs);
    expect(page.snapshot?.openProjects?.[1]?.workerSummaries).toBe(
      before?.openProjects?.[1]?.workerSummaries,
    );
  });

  it("names a new run and the new order, never the unchanged records", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1"), run("a2")] };
    page.accept(encodeSnapshotRead(sender, summary(a)));
    a.runs.unshift(run("a0"));
    const next = summary(a);
    const frame = encodeSnapshotUpdate(sender, next);
    expect(patchOf(frame).changed.map(([, entry]) => entry.record.id)).toEqual(["a0"]);
    expect(patchOf(frame).order.runs).toHaveLength(3);
    expect(patchOf(frame).values).toEqual({ "ids:a": ["a0", "a1", "a2"] });
    expect(page.accept(frame)).toBe("applied");
    expect(page.snapshot).toEqual(next);
  });

  it("resends no record when another open project is selected", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("shared"), run("a2")] };
    const b = { id: "b", runs: [run("shared", 9), run("b2")] };
    const relay = [run("shared", 4, true)];
    page.accept(encodeSnapshotRead(sender, summary(a, [b], relay)));
    const switched = summary(b, [a], relay);
    const frame = encodeSnapshotUpdate(sender, switched);
    expect(patchOf(frame).changed).toEqual([]);
    expect(page.accept(frame)).toBe("applied");
    expect(page.snapshot).toEqual(switched);
  });

  it("keeps differing copies of one record apart", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("twice", 1), run("twice", 2), run("twice", 1)] };
    page.accept(encodeSnapshotRead(sender, summary(a)));
    a.runs[1] = run("twice", 5);
    const next = summary(a);
    expect(page.accept(encodeSnapshotUpdate(sender, next))).toBe("applied");
    expect(page.snapshot).toEqual(next);
  });

  it("stays correct when a read lands between live frames and a change reverts", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1", 1)] };
    page.accept(encodeSnapshotRead(sender, summary(a)));
    page.accept(encodeSnapshotUpdate(sender, summary(a)));
    // The page rereads while the record differs, then the record returns to what was last sent.
    a.runs[0] = run("a1", 2);
    expect(page.accept(encodeSnapshotRead(sender, summary(a)))).toBe("applied");
    a.runs[0] = run("a1", 1);
    const reverted = summary(a);
    expect(page.accept(encodeSnapshotUpdate(sender, reverted))).toBe("applied");
    expect(page.snapshot).toEqual(reverted);
  });

  it("restores a record that left and returned between two frames a page saw", () => {
    const sender = encoder();
    const page = new Receiver();
    const other = new Receiver();
    const a = { id: "a", runs: [run("a1"), run("a2")] };
    page.accept(encodeSnapshotRead(sender, summary(a)));
    page.accept(encodeSnapshotUpdate(sender, summary(a)));
    // Another reader observes the list without a2; this page never sees that state.
    other.accept(encodeSnapshotRead(sender, summary({ id: "a", runs: [run("a1")] })));
    const back = summary(a);
    expect(page.accept(encodeSnapshotUpdate(sender, back))).toBe("applied");
    expect(page.snapshot).toEqual(back);
  });

  it("makes a page that missed a frame reread, and ignores frames it is already past", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1")] };
    page.accept(encodeSnapshotRead(sender, summary(a)));
    const seen = encodeSnapshotUpdate(sender, summary(a));
    expect(page.accept(seen)).toBe("applied");
    a.runs[0] = run("a1", 1);
    encodeSnapshotUpdate(sender, summary(a)); // lost on the way
    a.runs.push(run("a2"));
    const after = encodeSnapshotUpdate(sender, summary(a));
    expect(page.accept(after)).toBe("gap");
    expect(page.accept(seen)).toBe("stale");
    const current = summary(a);
    expect(page.accept(encodeSnapshotRead(sender, current))).toBe("applied");
    expect(page.snapshot).toEqual(current);
    expect(page.accept(after)).toBe("stale");
  });

  it("asks for a reread instead of sending a patch larger than its budget", () => {
    const sender = encoder(200);
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1")] };
    page.accept(encodeSnapshotRead(sender, summary(a)));
    a.runs.push(...Array.from({ length: 50 }, (_, i) => run(`new-${i}`)));
    const frame = encodeSnapshotUpdate(sender, summary(a));
    expect(patchOf(frame).changed).toEqual([]);
    expect(JSON.stringify(frame).length).toBeLessThan(400);
    expect(page.accept(frame)).toBe("gap");
    page.accept(encodeSnapshotRead(sender, summary(a)));
    a.runs[0] = run("a1", 1);
    const next = summary(a);
    expect(page.accept(encodeSnapshotUpdate(sender, next))).toBe("applied");
    expect(page.snapshot).toEqual(next);
  });

  it("asks for a reread when the first live frame precedes any read", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1")] };
    const early = encodeSnapshotUpdate(sender, summary(a));
    expect(patchOf(early).changed).toEqual([]);
    expect(page.accept(early)).toBe("gap");
    page.accept(encodeSnapshotRead(sender, summary(a)));
    expect(page.accept(early)).toBe("stale");
    expect(page.accept(encodeSnapshotUpdate(sender, summary(a)))).toBe("applied");
  });

  it("never applies a patch of one encoder to the base of another", () => {
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1")] };
    page.accept(encodeSnapshotRead(encoder(), summary(a)));
    const replacement = new RunDeltaEncoder("restarted", 1_000_000);
    encodeSnapshotRead(replacement, summary(a));
    expect(page.accept(encodeSnapshotUpdate(replacement, summary(a)))).toBe("gap");
    expect(page.accept(encodeSnapshotRead(replacement, summary(a)))).toBe("applied");
  });

  it("leaves an untagged snapshot and the page's base untouched", () => {
    const sender = encoder();
    const page = new Receiver();
    const a = { id: "a", runs: [run("a1")] };
    page.accept(encodeSnapshotRead(sender, summary(a)));
    const base = page.base;
    const explicit = summary({ id: "a", runs: [run("a1", 8)] });
    expect(page.accept(explicit)).toBe("applied");
    expect(page.snapshot).toEqual(explicit);
    expect(page.base).toBe(base);
  });

  it("reproduces every published summary through arbitrary changes, reads and losses", () => {
    let seed = 42;
    const random = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    const sender = encoder(4_000);
    const page = new Receiver();
    const projects: Project[] = [
      { id: "a", runs: [run("a0")] },
      { id: "b", runs: [run("b0"), run("b1")] },
      { id: "c", runs: [] },
    ];
    const relay: DesktopRun[] = [];
    let selected = 0;
    let created = 0;
    let applied = 0;
    const current = () =>
      summary(
        projects[selected] as Project,
        projects.filter((_, index) => index !== selected),
        relay,
      );
    page.accept(encodeSnapshotRead(sender, current()));
    for (let step = 0; step < 600; step++) {
      const project = projects[random(projects.length)] as Project;
      const action = random(8);
      if (action === 0)
        project.runs.splice(random(project.runs.length + 1), 0, run(`n${created++}`));
      else if (action === 1 && project.runs.length)
        project.runs.splice(random(project.runs.length), 1);
      else if (action === 2) selected = random(projects.length);
      else if (action === 3)
        relay.splice(0, relay.length, ...(random(2) ? [run("a0", step, true)] : []));
      else if (action === 4) project.runs.reverse();
      else if (project.runs.length) {
        const index = random(project.runs.length);
        const id = (project.runs[index] as DesktopRun).record.id;
        project.runs[index] = run(id, random(3));
      }
      const published = current();
      const frame = encodeSnapshotUpdate(sender, published);
      if (random(10) === 0) continue; // lost on the way
      let outcome = page.accept(frame);
      if (outcome === "gap") outcome = page.accept(encodeSnapshotRead(sender, current()));
      expect(outcome).toBe("applied");
      expect(page.snapshot).toEqual(published);
      applied++;
    }
    expect(applied).toBeGreaterThan(400);
  });
});

describe("project detail run patches", () => {
  const subscriptionId = "5a1c2a3e-8f0b-4c55-9d2e-0d2f8a0b1c11";
  const detail = (runs: DesktopRun[], revision: number, previous: number | null): DetailFrame => ({
    subscriptionId,
    scope: { kind: "project", projectId: subscriptionId, databaseEpoch: 0 },
    revision,
    previousRevision: previous,
    closed: false,
    payload: {
      kind: "project",
      projectId: subscriptionId,
      databaseEpoch: 0,
      directory: "/a",
      runs,
      events: [],
      files: null,
      worktrees: null,
      reviews: [],
      liveIds: [],
    },
  });
  const runsOf = (frame: DetailFrame) =>
    !frame.closed && frame.payload.kind === "project" ? frame.payload.runs : undefined;

  it("sends only the changed run of a project detail frame", () => {
    const sender = encoder();
    const runs = Array.from({ length: 300 }, (_, i) => run(`run-${i}`));
    const read = expandDetail(undefined, wire(encodeDetailRead(sender, detail(runs, 1, null))));
    if (typeof read === "string") throw new Error(read);
    expect(runsOf(read.frame)).toEqual(runs);

    runs[3] = run("run-3", 2);
    const live = encodeDetailUpdate(sender, detail(runs, 2, 1));
    expect(runsOf(live)).toEqual([]);
    expect(JSON.stringify(live).length).toBeLessThan(2_000);
    expect(expandDetail(undefined, wire(live))).toBe("gap");
    const next = expandDetail(read.base, wire(live));
    if (typeof next === "string") throw new Error(next);
    expect(next.frame).toEqual(detail(runs, 2, 1));
  });

  it("passes closed and conversation frames through unchanged", () => {
    const sender = encoder();
    const closed: DetailFrame = {
      subscriptionId,
      scope: { kind: "project", projectId: subscriptionId, databaseEpoch: 0 },
      revision: 3,
      previousRevision: 2,
      closed: true,
    };
    expect(encodeDetailUpdate(sender, closed)).toBe(closed);
    expect(encodeDetailRead(sender, closed)).toBe(closed);
    expect(expandDetail(undefined, closed)).toEqual({ frame: closed, base: undefined });
  });
});
