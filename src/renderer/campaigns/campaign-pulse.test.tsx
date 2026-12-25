import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CampaignPull, CampaignSummary, CampaignTask } from "../../bridge/index.js";
import { CampaignCard, type CardTab } from "./campaign-card.js";
import { CampaignHome } from "./campaign-home.js";
import {
  type AgentView,
  type CampaignRow,
  type CampaignView,
  campaignViews,
  PULSE_MS,
  pullWorking,
  pulseDelay,
  taskPaused,
  taskWorking,
  workingRuns,
} from "./campaign-model.js";
import { alignPulse, PULSE_ANIMATION } from "./campaign-pulse.js";

const task = (id: string, change: Partial<CampaignTask["task"]> = {}): CampaignTask => ({
  digest: `${id}-1`,
  modified: "",
  task: { format: 1, id, title: id, status: "open", ...change } as CampaignTask["task"],
});
const pull = (number: number, change: Partial<CampaignPull> = {}) =>
  ({
    repository: "acme/shop",
    number,
    title: `Change ${number}`,
    state: "open",
    updatedAt: "2026-12-23T11:00:00Z",
    ...change,
  }) as CampaignPull;
const view = (change: Partial<CampaignSummary>, agents: AgentView[] = []): CampaignView => {
  const summary = {
    id: "Orders",
    projectId: "p",
    title: "Orders",
    archived: false,
    tasks: [],
    unreadable: [],
    questions: [],
    limits: { autonomy: "pull_request", dailyMinutes: null },
    confirmations: [],
    pullRequests: [],
    ...change,
  } as unknown as CampaignSummary;
  const [made] = campaignViews([summary], [], []);
  if (!made) throw new Error("no view");
  return { ...made, agents };
};
const noop = () => {};
const card = (shown: CampaignView, tab: CardTab, selected?: CampaignRow) =>
  renderToStaticMarkup(
    <CampaignCard
      view={shown}
      version={1}
      selected={selected}
      disabled={false}
      open
      onToggle={noop}
      onOpen={noop}
      tab={tab}
      onTab={noop}
      subagents={false}
      onSubagents={noop}
      files={async () => []}
      onOwner={noop}
      onAgent={noop}
      onAssistant={noop}
      onNewAssistant={noop}
      onEditAssistant={noop}
      onArchiveAssistant={noop}
      onItem={noop}
    />,
  );
const home = (shown: CampaignView) =>
  renderToStaticMarkup(
    <CampaignHome
      view={shown}
      now={Date.parse("2026-12-23T12:00:00Z")}
      onOwner={noop}
      onAgent={noop}
      onAssistant={noop}
      onItem={noop}
    />,
  );
/** The markup of the list item that holds `label`, up to its end. */
const boxOf = (html: string, label: string) => {
  const at = html.indexOf(label);
  if (at < 0) throw new Error(`no ${label}`);
  const end = html.indexOf("</li>", at);
  return html.slice(html.lastIndexOf("<li", at), end);
};
const steps = [{ text: "Read", done: true }, { text: "Write" }];
const writer: AgentView = { id: "run-1", label: "Writer", state: "working" };

describe("which bars pulse", () => {
  it("pulses a task in progress or with an agent at work, never a finished or blocked one", () => {
    const working = workingRuns([writer, { id: "run-2", label: "Idle", state: "idle" }]);
    expect([...working]).toEqual(["run-1"]);
    expect(taskWorking({ status: "in_progress" }, new Set())).toBe(true);
    expect(taskWorking({ status: "open" }, new Set())).toBe(false);
    expect(taskWorking({ status: "open", agents: [{ id: "run-1" }] }, working)).toBe(true);
    expect(taskWorking({ status: "open", agents: [{ id: "run-2" }] }, working)).toBe(false);
    expect(taskWorking({ status: "open", steps: [{ text: "a", agent: "run-1" }] }, working)).toBe(
      true,
    );
    for (const status of ["done", "cancelled", "blocked"] as const)
      expect(taskWorking({ status, agents: [{ id: "run-1" }] }, working)).toBe(false);
    expect(taskPaused({ status: "open" }, false, true)).toBe(true);
    expect(taskPaused({ status: "blocked" }, false, true)).toBe(true);
    expect(taskPaused({ status: "cancelled" }, false, true)).toBe(true);
    expect(taskPaused({ status: "open" }, false, false)).toBe(false);
    expect(taskPaused({ status: "blocked" }, false, false)).toBe(false);
    expect(taskPaused({ status: "in_progress" }, true, true)).toBe(false);
    expect(taskPaused({ status: "done" }, false, true)).toBe(false);
  });

  it("pulses an open pull request whose checks run, that is queued, or whose task's agent works", () => {
    const none = new Set<string>();
    const pending = { state: "pending", total: 3, failed: 0, pending: 2 } as const;
    const passed = { state: "success", total: 3, failed: 0, pending: 0 } as const;
    expect(pullWorking({ state: "open", checks: pending }, [], none)).toBe(true);
    expect(pullWorking({ state: "queued" }, [], none)).toBe(true);
    expect(pullWorking({ state: "open", checks: passed }, [], none)).toBe(false);
    const linked = { id: "t", status: "in_progress" as const, agents: [{ id: "run-1" }] };
    const tasks = [linked];
    expect(pullWorking({ state: "open", taskId: "t" }, tasks, new Set(["run-1"]))).toBe(true);
    expect(pullWorking({ state: "open", taskId: "t" }, tasks, none)).toBe(false);
    expect(pullWorking({ state: "open", taskId: "gone" }, tasks, new Set(["run-1"]))).toBe(false);
    const finished = [{ ...linked, status: "done" as const }];
    expect(pullWorking({ state: "open", taskId: "t" }, finished, new Set(["run-1"]))).toBe(false);
    for (const state of ["merged", "closed"] as const)
      expect(pullWorking({ state, checks: pending }, [], none)).toBe(false);
  });
});

describe("one pulse for every bar", () => {
  it("puts a bar that starts at any time in the phase of the page's clock", () => {
    expect(PULSE_MS).toBe(1_600);
    for (const start of [0, 1, 1_234, 1_599.6, 1_600, 5_432.1, 987_654.3]) {
      const delay = Number.parseFloat(pulseDelay(start));
      expect(delay).toBeLessThanOrEqual(0);
      expect(delay).toBeGreaterThanOrEqual(-PULSE_MS);
      // The animation's own time at `start` is `-delay`; it equals the clock's place in a pulse.
      const offset = (((start + delay) % PULSE_MS) + PULSE_MS) % PULSE_MS;
      expect(Math.min(offset, PULSE_MS - offset)).toBeLessThanOrEqual(0.5);
    }
  });
});

describe("one pulse for bars that start late", () => {
  const animation = (animationName: string, delay: number, startTime: number | null) => ({
    animationName,
    startTime,
    effect: { getTiming: () => ({ delay }) },
  });
  it("pins a pulse that started after its bar was drawn to the page's clock", () => {
    const late = animation(PULSE_ANIMATION, -1_234, 98_765);
    const onTime = animation(PULSE_ANIMATION, -500, 500);
    const other = animation("cds--progress-bar-indeterminate", 0, 42);
    const plain = { startTime: 7, effect: null };
    alignPulse({ getAnimations: () => [late, onTime, other, plain] as unknown as Animation[] });
    // Start time plus delay is the clock's zero, for every pulse whenever it began.
    expect(late.startTime).toBe(1_234);
    expect(onTime.startTime).toBe(500);
    expect(other.startTime).toBe(42);
    expect(plain.startTime).toBe(7);
  });
});

describe("pulsing bars on a campaign's card", () => {
  it("marks the bars of working tasks, fades idle or blocked tasks with progress, and keeps what they say", () => {
    const shown = view(
      {
        tasks: [
          task("writing", { status: "in_progress", steps }),
          task("waiting", { status: "open", steps: [{ text: "Read" }], agents: [{ id: "run-1" }] }),
          task("idle", { status: "open", steps }),
          task("unstarted", { status: "open", steps: [{ text: "Read" }] }),
          task("stuck", { status: "blocked", steps }),
          task("finished", { status: "done", steps: [{ text: "Read", done: true }] }),
        ],
      },
      [writer],
    );
    const tab = card(shown, "tasks", { kind: "task", campaignId: "Orders", taskId: "finished" });
    const writing = boxOf(tab, 'aria-label="writing');
    expect(writing).toContain('data-pulse="fill"');
    expect(writing).not.toContain("data-paused");
    expect(writing).toMatch(/--campaign-pulse-delay:-\d+ms/);
    expect(writing).toContain('aria-label="writing, 1 of 2 steps done, next: Write"');
    // Nothing is filled yet, so the track pulses in its place.
    expect(boxOf(tab, 'aria-label="waiting')).toContain('data-pulse="track"');
    expect(boxOf(tab, 'aria-label="waiting')).not.toContain("data-paused");
    expect(boxOf(tab, 'aria-label="idle')).toContain('data-paused=""');
    expect(boxOf(tab, 'aria-label="idle')).not.toContain("data-pulse");
    expect(boxOf(tab, 'aria-label="unstarted')).not.toContain("data-paused");
    expect(boxOf(tab, 'aria-label="stuck')).toContain('data-paused=""');
    expect(boxOf(tab, 'aria-label="stuck')).not.toContain("data-pulse");
    expect(boxOf(tab, 'aria-label="stuck')).not.toContain("--campaign-pulse-delay");
    expect(boxOf(tab, 'aria-label="finished')).not.toContain("data-paused");
  });

  it("marks the checks bar of a pull request that is still worked on", () => {
    const shown = view({
      pullRequests: [
        pull(7, { checks: { state: "pending", total: 4, failed: 0, pending: 1 } }),
        pull(8, { checks: { state: "success", total: 4, failed: 0, pending: 0 } }),
        pull(9, { checks: { state: "pending", total: 4, failed: 0, pending: 4 } }),
      ],
    });
    const tab = card(shown, "pulls");
    expect(boxOf(tab, "#7 Change 7")).toContain('data-pulse="fill"');
    expect(boxOf(tab, "#8 Change 8")).not.toContain("data-pulse");
    expect(boxOf(tab, "#9 Change 9")).toContain('data-pulse="track"');
  });
});

describe("pulsing bars on Campaign Home", () => {
  it("marks the bar of a working task, fades idle or blocked tasks with progress, and keeps its progress values", () => {
    const html = home(
      view({
        tasks: [
          task("Write rows", { status: "in_progress", steps }),
          task("Paused rows", { status: "open", steps }),
          task("Empty rows", { status: "open", steps: [{ text: "Read" }] }),
          task("Stuck rows", { status: "blocked", steps }),
        ],
      }),
    );
    const writing = boxOf(html, 'title="Write rows"');
    expect(writing).toMatch(/^<li class="campaign-home-task" data-pulse="fill" style="--campaign/);
    expect(writing).toMatch(/role="progressbar"[^>]*aria-valuenow="1"/);
    expect(writing).toContain('aria-valuemax="2"');
    const paused = boxOf(html, 'title="Paused rows"');
    expect(paused).toMatch(/^<li class="campaign-home-task" data-paused="">/);
    const empty = boxOf(html, 'title="Empty rows"');
    expect(empty).toMatch(/^<li class="campaign-home-task">/);
    const stuck = boxOf(html, 'title="Stuck rows"');
    expect(stuck).toMatch(/^<li class="campaign-home-task" data-paused="">/);
    expect(stuck).toMatch(/role="progressbar"[^>]*aria-valuenow="1"/);
  });
});
