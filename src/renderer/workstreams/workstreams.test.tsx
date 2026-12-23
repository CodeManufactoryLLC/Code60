import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  CustomAgentSummary,
  DesktopRun,
  OrchestrationChat,
  WorkstreamPull,
  WorkstreamSummary,
  WorkstreamTask,
} from "../../bridge/index.js";
import { CarbonTree, type TreeItem } from "../carbon/tree.js";
import { CreateWorkstreamDialog } from "./create-workstream.js";
import { HomeRepository, WorkstreamHome } from "./workstream-home.js";
import {
  HOME_ROWS,
  homeRows,
  homeWaiting,
  isQuiet,
  matchingViews,
  parseRow,
  provisionalTitle,
  pullStats,
  rowKey,
  splitPulls,
  statText,
  stepMarks,
  taskBar,
  type WorkstreamView,
  workspaceEntries,
  workstreamViews,
} from "./workstream-model.js";
import { TaskView, taskChanges } from "./workstream-panel.js";
import { WorkstreamQuestions } from "./workstream-questions.js";
import { WorkstreamTree, workstreamItems } from "./workstream-tree.js";

const task = (id: string, change: Partial<WorkstreamTask["task"]> = {}): WorkstreamTask => ({
  digest: `${id}-1`,
  modified: "",
  task: { format: 1, id, title: id, status: "open", ...change } as WorkstreamTask["task"],
});
const summary = (id: string, change: Partial<WorkstreamSummary> = {}) =>
  ({
    id,
    projectId: "p",
    title: id,
    archived: false,
    tasks: [],
    unreadable: [],
    questions: [],
    limits: { autonomy: "pull_request", dailyMinutes: null },
    confirmations: [],
    pullRequests: [],
    ...change,
  }) as unknown as WorkstreamSummary;
const asked = { id: "q", question: "Right?", path: "specs/a.md", digest: "d", askedAt: "" };
const noop = () => {};

describe("the workstream list", () => {
  it("puts what needs the person first and keeps each agent with its workstream", () => {
    const owner = {
      id: "chat-1",
      state: "idle",
      run: { id: "owner-1", status: "idle", pending: [] },
      workstream: { id: "one" },
      workers: ["run-1"],
    } as unknown as OrchestrationChat;
    const run = {
      record: { id: "run-1", status: "completed" },
      label: "Writer",
    } as unknown as DesktopRun;
    const views = workstreamViews(
      [summary("one"), summary("two", { questions: [asked] })],
      [owner],
      [run],
    );
    expect(views.map((view) => [view.summary.id, view.waiting])).toEqual([
      ["two", 1],
      ["one", 0],
    ]);
    expect(views[0]?.agents).toEqual([]);
    expect(views[1]?.agents).toHaveLength(2);
    // The Work Owner sits right under Agents, and the agents it started have a group there.
    const agents = workstreamItems(views, new Map())
      .find((item) => item.label === "one")
      ?.children?.find((item) => item.label === "Agents")?.children;
    expect(agents?.map((item) => item.label)).toEqual(["Work Owner", "Subagents"]);
    expect(agents?.[1]?.children?.map((item) => JSON.parse(item.id).runId)).toEqual(["run-1"]);
  });

  it("displays origami handle icons and hover tooltips on workstream subagents only", () => {
    const owner = {
      id: "chat-1",
      state: "idle",
      run: { id: "owner-1", status: "idle", pending: [] },
      workstream: { id: "one" },
      workers: ["run-active", "run-done"],
      workerLabels: { "run-active": "Test runner", "run-done": "Docs writer" },
    } as unknown as OrchestrationChat;
    const activeRun = {
      record: {
        id: "run-active",
        status: "running",
        handle: { name: "humble-dragonfly", animal: "dragonfly", color: "red" },
      },
      view: { id: "run-active", status: "running", pending: [] },
    } as unknown as DesktopRun;
    const archivedRun = {
      record: {
        id: "run-done",
        status: "finished",
        handle: { name: "calm-fox", animal: "fox", color: "blue" },
      },
    } as unknown as DesktopRun;
    const views = workstreamViews([summary("one")], [owner], [activeRun, archivedRun]);
    const items = workstreamItems(views, new Map());
    const agentsGroup = items
      .find((item) => item.label === "one")
      ?.children?.find((item) => item.label === "Agents")?.children;

    // Work Owner has no origami icon or handle tooltip.
    const workOwner = agentsGroup?.find((item) => item.label === "Work Owner");
    expect(workOwner?.iconUrl).toBeUndefined();
    expect(workOwner?.tooltip).toBeUndefined();

    // Active and archived subagents both carry their origami icon and hover tooltip.
    const subagents = agentsGroup?.find((item) => item.label === "Subagents")?.children;
    const activeItem = subagents?.find((item) => item.label === "Test runner");
    expect(activeItem?.iconUrl).toBeTruthy();
    expect(activeItem?.tooltip).toBe("humble-dragonfly");

    const archivedItem = subagents
      ?.find((item) => item.label === "Archived")
      ?.children?.find((item) => item.label === "Docs writer");
    expect(archivedItem?.iconUrl).toBeTruthy();
    expect(archivedItem?.tooltip).toBe("calm-fox");

    // CarbonTree renders the leading img icon and data-tooltip without showing the handle inline.
    const expanded = new Set([
      rowKey({ kind: "workstream", workstreamId: "one" }),
      rowKey({ kind: "group", workstreamId: "one", group: "agents" }),
      rowKey({ kind: "group", workstreamId: "one", group: "subagents" }),
    ]);
    const html = renderToStaticMarkup(
      <CarbonTree
        label="Workstreams"
        items={items}
        size="sm"
        chevrons="end"
        expanded={expanded}
        onExpandedChange={noop}
        onSelect={noop}
      />,
    );
    expect(html).toContain('data-tooltip="humble-dragonfly"');
    expect(html).toContain('class="cds--tree-node__icon code60-tree__icon"');
    expect(html).not.toContain(">humble-dragonfly<");
  });

  it("finds a workstream by its name or by a task", () => {
    const views = workstreamViews(
      [summary("Orders", { tasks: [task("Write rows")] }), summary("Login")],
      [],
      [],
    );
    const names = (query: string) => matchingViews(views, query).map((view) => view.summary.id);
    expect(names("order")).toEqual(["Orders"]);
    expect(names("ROWS")).toEqual(["Orders"]);
    expect(names("nothing")).toEqual([]);
  });

  it("reads every row back from its key, also with separators in a path", () => {
    for (const row of [
      { kind: "file", workstreamId: "w", path: "a:b/c d.md" },
      { kind: "task", workstreamId: "w", taskId: "t" },
      { kind: "group", workstreamId: "w", group: "agents" },
      { kind: "archive" },
    ] as const)
      expect(parseRow(rowKey(row))).toEqual(row);
  });

  it("names a workstream from the first line until the Work Owner does", () => {
    expect(provisionalTitle("  Export orders \nas CSV")).toBe("Export orders");
    expect(provisionalTitle("x".repeat(500)).length).toBeLessThan(200);
  });
});

describe("the workstream tree", () => {
  it("lists a workstream's assistants with their state, and archived ones apart", () => {
    const agent = (id: string, change: Partial<CustomAgentSummary> = {}) =>
      ({ id, name: id, revision: 1, archived: false, workstream: "one", ...change }) as const;
    const chat = {
      id: "chat-1",
      customAgentId: "Tracker",
      run: { id: "r", status: "waiting", pending: [{}] },
    } as unknown as OrchestrationChat;
    const views = workstreamViews(
      [summary("one"), summary("two")],
      [chat],
      [],
      [agent("Tracker"), agent("Old", { archived: true }), agent("Else", { workstream: "two" })],
    );
    const [first] = views;
    expect(first?.summary.id).toBe("one");
    expect(first?.waiting).toBe(1);
    expect(isQuiet({ ...(first as WorkstreamView), waiting: 0 })).toBe(false);
    // A card of questions needs the person too.
    const asking = { ...chat, optionCards: [{ id: "c" }] } as unknown as OrchestrationChat;
    const [held] = workstreamViews([summary("one")], [asking], [], [agent("Tracker")]);
    expect(held?.waiting).toBe(2);
    const idle = { ...asking, run: { id: "r", status: "idle", pending: [] } };
    const [open] = workstreamViews(
      [summary("one")],
      [idle as unknown as OrchestrationChat],
      [],
      [agent("Tracker")],
    );
    expect(homeWaiting(open as WorkstreamView)).toMatchObject([{ label: "Tracker" }]);
    const group = workstreamItems(views, new Map())[0]?.children?.[0];
    expect(group?.label).toBe("Assistants");
    expect(group?.children?.map(({ label }) => label)).toEqual([
      "Tracker",
      "Add assistant",
      "Archived",
    ]);
    expect(group?.children?.[2]?.children?.map(({ label }) => label)).toEqual(["Old"]);
    expect(matchingViews(views, "else").map((view) => view.summary.id)).toEqual(["two"]);
  });

  it("lists subagents whose work is over under Archived, and none that may need a look", () => {
    const archived = (
      status: string,
      tasks: readonly WorkstreamTask["task"]["status"][],
      change: Partial<DesktopRun> = {},
      discardedAt?: string,
    ) => {
      const run = {
        record: { id: "run-1", status, ...(discardedAt ? { discardedAt } : {}) },
        ...change,
      } as unknown as DesktopRun;
      const owner = {
        id: "chat-1",
        run: { id: "owner-1", status: "idle", pending: [] },
        workstream: { id: "one" },
        workers: ["run-1"],
      } as unknown as OrchestrationChat;
      const linked = tasks.map((state, index) =>
        task(`t${index}`, { status: state, agents: [{ id: "run-1", label: "Writer" }] }),
      );
      const items = workstreamItems(
        workstreamViews([summary("one", { tasks: linked })], [owner], [run]),
        new Map(),
      );
      const agents = items[0]?.children?.find(({ label }) => label === "Agents")?.children ?? [];
      // The Work Owner is never archived, and the subagent has one row in either place.
      expect(agents.map(({ label }) => label)).toEqual(["Work Owner", "Subagents"]);
      const rows = agents[1]?.children ?? [];
      const group = rows.find(({ label }) => label === "Archived");
      expect([...rows.filter((row) => !row.branch), ...(group?.children ?? [])]).toEqual([
        expect.objectContaining({ id: expect.stringContaining("run-1") }),
      ]);
      if (group) expect(group.detail).toBe("1");
      return !!group;
    };
    expect(archived("failed", ["open"], {}, "2026-12-23T00:00:00.000Z")).toBe(true);
    // A restart ends an idle subagent as finished or cancelled, so its tasks decide.
    const ended = ["finished", "cancelled"];
    for (const status of [...ended, "idle", "failed", "timed_out", "interrupted"]) {
      expect(archived(status, ["done", "cancelled"])).toBe(true);
      expect(archived(status, ["done", "open"])).toBe(false);
      expect(archived(status, [])).toBe(ended.includes(status));
    }
    for (const status of ["queued", "running", "waiting", "paused"])
      expect(archived(status, ["done"])).toBe(false);
    // Given more to do, it comes back: the live view counts, and so does a waiting message.
    const view = { status: "running", pending: [] } as unknown as NonNullable<DesktopRun["view"]>;
    expect(archived("finished", ["done"], { view })).toBe(false);
    const queued = [{}] as unknown as NonNullable<DesktopRun["queued"]>;
    expect(archived("finished", ["done"], { queued })).toBe(false);
  });

  it("shows one box per step, and Archived apart", () => {
    const steps = [{ text: "Read", done: true }, { text: "Write" }];
    expect(stepMarks({ steps })).toMatchObject({ next: "Write" });
    const items = workstreamItems(
      workstreamViews(
        [summary("one", { tasks: [task("t", { steps })] }), summary("old", { archived: true })],
        [],
        [],
      ),
      new Map(),
    );
    expect(items.map((item) => item.label)).toEqual(["one", "Archived"]);
    const tasks = items[0]?.children?.find((item) => item.label === "Tasks");
    expect(tasks?.children?.map((item) => item.label)).toEqual(["t", "Add task"]);
    expect(tasks?.children?.[0]?.spoken).toBe("1 of 2 steps done, next: Write");
  });

  it("puts a workstream with nothing going on in Quiet, and none that needs a look", () => {
    const done = task("t", { status: "done" });
    const views = (change: Partial<WorkstreamSummary>) =>
      workstreamViews([summary("one", { tasks: [done], ...change })], [], []);
    const labels = (change: Partial<WorkstreamSummary>) =>
      workstreamItems(views(change), new Map(), isQuiet).map((item) => item.label);
    expect(labels({})).toEqual(["Quiet"]);
    for (const busy of [
      { tasks: [done, task("u")] },
      { questions: [asked] },
      { unreadable: [{ id: "x", problem: "bad" }] },
      { problem: "gone" },
      { briefing: "waiting" as const },
      { reviewing: true },
    ])
      expect(labels(busy)).toEqual(["one"]);
    const [view] = views({});
    if (!view) throw new Error("no view");
    const agents = [{ id: "a", label: "Work Owner", state: "working" as const }];
    expect(isQuiet({ ...view, agents })).toBe(false);
    // A search shows what it found, not a closed group.
    expect(workstreamItems([view], new Map()).map((item) => item.label)).toEqual(["one"]);
  });

  it("gives icons only to the files and folders of the workspace", () => {
    const agent = (id: string, change: Partial<CustomAgentSummary> = {}) =>
      ({ id, name: id, revision: 1, archived: false, workstream: "one", ...change }) as const;
    const [view] = workstreamViews(
      [
        summary("one", {
          tasks: [
            task("open"),
            task("stuck", { status: "blocked" }),
            task("t", { status: "done" }),
          ],
          unreadable: [{ id: "x", problem: "bad" }],
          pullRequests: [{ number: 7, title: "Change" }],
        } as unknown as Partial<WorkstreamSummary>),
      ],
      [],
      [],
      [agent("Tracker"), agent("Old", { archived: true })],
    );
    if (!view) throw new Error("no view");
    const agents = [{ id: "a", label: "Work Owner", state: "working" as const }];
    const folders = new Map([
      [
        "one:",
        [
          { path: "docs", directory: true, modified: "" },
          { path: "notes.md", directory: false, modified: "" },
        ],
      ],
      [
        "one:docs",
        [
          { path: "docs/deep", directory: true, modified: "" },
          { path: "docs/a.md", directory: false, modified: "" },
        ],
      ],
    ]);
    const items = workstreamItems([{ ...view, agents }], folders);
    const rows = (list: readonly TreeItem[]): TreeItem[] =>
      list.flatMap((item) => [item, ...rows(item.children ?? [])]);
    const all = rows(items);
    const branches = all.filter((item) => item.branch);
    expect(branches.map((item) => item.label)).toEqual(
      expect.arrayContaining([
        "Assistants",
        "Archived",
        "Workspace",
        "docs",
        "deep",
        "Agents",
        "Tasks",
        "Finished",
        "Pull requests",
      ]),
    );
    expect(all.filter((item) => item.icon).map((item) => item.label)).toEqual([
      "docs",
      "deep",
      "a.md",
      "notes.md",
    ]);
  });

  it("leaves the tasks folder out of the workspace", () => {
    const entries = [
      { path: "tasks", directory: true, modified: "" },
      { path: "notes.md", directory: false, modified: "" },
    ];
    expect(workspaceEntries("", entries).map((entry) => entry.path)).toEqual(["notes.md"]);
  });

  it("offers Create Workstream before there is one, and hides on a search without a match", () => {
    const props = {
      views: [],
      error: "",
      version: 0,
      selected: undefined,
      disabled: false,
      files: vi.fn(),
      onCreate: noop,
      onOpen: noop,
      onReopen: noop,
      onAgent: noop,
      onAssistant: noop,
      onNewAssistant: noop,
      onRestoreAssistant: noop,
      onItem: noop,
    };
    expect(renderToStaticMarkup(<WorkstreamTree {...props} query="" />)).toContain(
      "Create Workstream",
    );
    expect(renderToStaticMarkup(<WorkstreamTree {...props} query="x" />)).toBe("");
  });
});

describe("a task's editor", () => {
  const saved = task("t", {
    title: "Write",
    notes: "N",
    steps: [{ text: "Read", done: true, agent: "run-1" }, { text: "Write" }],
  });
  const draft = {
    title: "Write",
    status: "open" as const,
    notes: "N",
    steps: [
      { text: "Read", done: true, agent: "run-1" },
      { text: "Write", done: false },
    ],
  };

  it("sends only what changed and keeps which agent did a step", () => {
    expect(taskChanges(draft, saved)).toEqual({});
    expect(taskChanges({ ...draft, notes: "" }, saved)).toEqual({ notes: "" });
    const steps = [...draft.steps, { text: "  ", done: false }, { text: "Tell", done: false }];
    expect(taskChanges({ ...draft, steps }, saved)).toEqual({
      steps: [{ text: "Read", done: true, agent: "run-1" }, { text: "Write" }, { text: "Tell" }],
    });
  });

  it("opens a linked agent only while it exists", () => {
    const linked = task("t", { agents: [{ id: "gone", label: "Old writer" }] });
    const html = renderToStaticMarkup(
      <TaskView
        saved={linked}
        agents={[]}
        kept={{ get: () => undefined, set: noop }}
        onSave={vi.fn()}
        onAgent={noop}
        onFile={noop}
        onPull={noop}
      />,
    );
    expect(html).toContain("<p>Old writer</p>");
  });
});

it("offers answers only on a question that shows a file", () => {
  const card = (path?: string) =>
    renderToStaticMarkup(
      <WorkstreamQuestions
        questions={[{ id: "q", question: "Right?", askedAt: "", ...(path ? { path } : {}) }]}
        readFile={vi.fn()}
        openLink={vi.fn()}
        onOpenFile={noop}
        onAnswer={vi.fn()}
      />,
    );
  expect(card("specs/a.md")).toContain("Approve");
  expect(card()).not.toContain("Approve");
});

it("asks for a project folder when none is open", () => {
  const html = renderToStaticMarkup(
    <CreateWorkstreamDialog
      projects={[]}
      initialProject={undefined}
      defaults={{ autonomy: "pull_request", dailyMinutes: null }}
      onCreate={vi.fn()}
      onOpenProject={noop}
      onClose={noop}
    />,
  );
  expect(html).toContain("Open Project Folder");
});

describe("Workstream Home", () => {
  const NOW = Date.parse("2026-12-23T12:00:00Z");
  const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
  const pull = (number: number, change: Partial<WorkstreamPull> = {}) =>
    ({
      repository: "acme/shop",
      number,
      title: `Change ${number}`,
      state: "open",
      updatedAt: hoursAgo(1),
      ...change,
    }) as WorkstreamPull;
  const home = (change: Partial<WorkstreamSummary> = {}, view: Partial<WorkstreamView> = {}) => {
    const [made] = workstreamViews([summary("Orders", change)], [], []);
    if (!made) throw new Error("no view");
    return renderToStaticMarkup(
      <WorkstreamHome
        view={{ ...made, ...view }}
        now={NOW}
        onOwner={noop}
        onAgent={noop}
        onAssistant={noop}
        onItem={noop}
      />,
    );
  };

  it("fills a task's bar by its steps, and says what an empty bar means", () => {
    const steps = [{ text: "Read", done: true }, { text: "Write" }, { text: "Tell" }];
    expect(taskBar({ status: "open", steps })).toEqual({
      value: 1,
      max: 3,
      text: "1 of 3 steps done",
    });
    expect(taskBar({ status: "blocked", steps }).text).toBe("Blocked, 1 of 3 steps done");
    expect(taskBar({ status: "open" })).toEqual({ value: 0, max: 1, text: "No steps" });
    expect(taskBar({ status: "done" })).toEqual({ value: 1, max: 1, text: "Done" });
    const html = home({ tasks: [task("Write rows", { steps })] });
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="1"/);
    expect(html).toMatch(/aria-valuemax="3"/);
    expect(html).toContain("Progress of Write rows");
    expect(html).toContain("1 of 3 steps done");
  });

  it("shows open tasks first and cuts a long list off until Show All", () => {
    const open = Array.from({ length: HOME_ROWS + 2 }, (_, at) => `open-${at}`);
    expect(homeRows(open, ["done"], false)).toEqual({ rows: open.slice(0, HOME_ROWS), hidden: 3 });
    expect(homeRows(open, ["done"], true)).toEqual({ rows: [...open, "done"], hidden: 0 });
    const html = home({
      tasks: [...open.map((id) => task(id)), task("finished", { status: "done" })],
    });
    expect(html).toContain("open-4");
    expect(html).not.toContain("open-5");
    expect(html).not.toContain("finished");
    expect(html).toContain(`Show All (${HOME_ROWS + 3})`);
    expect(home({ tasks: [task("finished", { status: "done" })] })).toContain("No open tasks");
  });

  it("groups pull requests into open and closed, with a count on each", () => {
    const pulls = [
      pull(9, { state: "queued" }),
      pull(8),
      pull(7, { state: "merged" }),
      pull(6, { state: "closed" }),
      pull(5, { state: "merged" }),
    ];
    const split = splitPulls(pulls);
    expect(split.open.map(({ number }) => number)).toEqual([9, 8]);
    expect(split.closed.map(({ number }) => number)).toEqual([7, 6, 5]);
    const html = home({ pullRequests: pulls });
    expect(html).toContain("Open (2)");
    expect(html).toContain("Closed (3)");
    expect(html).toContain("PR 8 - Change 8");
    expect(html).toContain("In merge queue");
    // Open starts unfolded and Closed folded.
    expect([...html.matchAll(/aria-expanded="(true|false)"/g)].map(([, open]) => open)).toEqual([
      "true",
      "false",
    ]);
  });

  it("counts the merges of the last 24 hours, by the day and by the hour", () => {
    const pulls = [
      pull(1, { state: "merged", mergedAt: hoursAgo(1) }),
      pull(2, { state: "merged", mergedAt: hoursAgo(23) }),
      pull(3, { state: "merged", mergedAt: hoursAgo(25), updatedAt: hoursAgo(1) }),
      pull(4, { state: "closed" }),
      pull(5),
    ];
    expect(pullStats(pulls, NOW)).toEqual({ perDay: 2, perHour: 2 / 24 });
    expect(pullStats([], NOW)).toEqual({ perDay: 0, perHour: 0 });
    expect(statText(2)).toBe("2.0");
    expect(statText(14.44)).toBe("14.4");
    // By the hour two places are shown, so one merge in a day does not read as none.
    expect(statText(1 / 24, 2)).toBe("0.04");
    expect(statText(2 / 24, 2)).toBe("0.08");
    expect(statText(14.4 / 24, 2)).toBe("0.60");
    const html = home({ pullRequests: pulls });
    expect(html).toMatch(/PRs\/hour<\/dt><dd><span>0\.08</);
    expect(html).toMatch(/PRs\/day<\/dt><dd><span>2\.0</);
  });

  it("shows a dash and no number when a merge time is not known", () => {
    // Merged before merge times were kept. Its record never changes before the merge, so one
    // that last changed more than a day ago is known not to count.
    const old = pull(1, { state: "merged", updatedAt: hoursAgo(30) });
    expect(pullStats([old, pull(2, { state: "merged", mergedAt: hoursAgo(2) })], NOW)).toEqual({
      perDay: 1,
      perHour: 1 / 24,
    });
    const unknown = pull(3, { state: "merged", updatedAt: hoursAgo(2) });
    expect(pullStats([old, unknown], NOW)).toBeUndefined();
    expect(pullStats([pull(4, { state: "merged", mergedAt: "soon" })], NOW)).toBeUndefined();
    expect(statText(undefined)).toBe("-");
    expect(statText(undefined, 2)).toBe("-");
    const html = home({ pullRequests: [unknown] });
    expect(html).toMatch(/PRs\/day<\/dt><dd><span aria-hidden="true">-<\/span><span[^>]*>Unknown</);
    expect(html).not.toMatch(/<dd><span>\d/);
  });

  it("says so in each part of a workstream that has nothing yet, and keeps its Work Owner", () => {
    const html = home();
    expect(html).toContain("No tasks yet");
    expect(html).toContain("No pull requests yet");
    expect(html).toContain("Work Owner");
    expect(html).not.toContain("Needs You");
    for (const name of ["Agents", "Tasks", "Pull Requests", "Stats"])
      expect(html).toMatch(new RegExp(`<h3 id="[^"]+">${name}</h3>`));
    expect(html).toContain('aria-label="Orders home"');
  });

  it("names the repository, and nothing until it is known", () => {
    expect(renderToStaticMarkup(<HomeRepository repository="acme/shop" />)).toContain(
      "github.com/acme/shop",
    );
    expect(renderToStaticMarkup(<HomeRepository repository={undefined} />)).toBe("");
  });

  it("points at who waits on the person, and at a used-up day", () => {
    const agent = { id: "Tracker", name: "Tracker", revision: 1, archived: false };
    const view = {
      agents: [
        { id: "owner", label: "Work Owner", state: "waiting" as const },
        { id: "run", label: "Writer", state: "working" as const },
      ],
      assistants: [
        { agent: { ...agent, workstream: "Orders" }, state: "waiting" as const },
        { agent: { ...agent, id: "Old", archived: true }, state: "waiting" as const },
      ],
    };
    expect(homeWaiting(view)).toEqual([
      { kind: "agent", id: "owner", label: "Work Owner" },
      { kind: "assistant", id: "Tracker", label: "Tracker" },
    ]);
    const html = home({}, { ...view, held: true, waiting: 2 });
    expect(html).toContain("Needs You");
    expect(html).toContain("Daily limit reached");
    expect(html).toContain("Needs you");
    expect(html).toContain("Working");
  });
});
