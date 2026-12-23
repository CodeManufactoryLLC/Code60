import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  CustomAgentSummary,
  DesktopRun,
  OrchestrationChat,
  WorkstreamSummary,
  WorkstreamTask,
} from "../../bridge/index.js";
import type { TreeItem } from "../carbon/tree.js";
import { CreateWorkstreamDialog } from "./create-workstream.js";
import {
  isQuiet,
  matchingViews,
  parseRow,
  provisionalTitle,
  rowKey,
  stepMarks,
  type WorkstreamView,
  workspaceEntries,
  workstreamViews,
} from "./workstream-model.js";
import { TaskPanel, taskChanges } from "./workstream-panel.js";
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
    expect(workstreamViews([summary("one")], [asking], [], [agent("Tracker")])[0]?.waiting).toBe(2);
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
      const rows = items[0]?.children?.find(({ label }) => label === "Agents")?.children ?? [];
      // The Work Owner is never archived, and the subagent has one row in either place.
      expect(rows[0]?.label).toBe("Work Owner");
      const group = rows.find(({ label }) => label === "Archived");
      expect([...rows.slice(1).filter((row) => !row.branch), ...(group?.children ?? [])]).toEqual([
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

  it("gives no row that opens an icon, and keeps the icons of the rows inside", () => {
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
    expect(branches.filter((item) => item.icon).map((item) => item.label)).toEqual([]);
    const withIcon = all.filter((item) => !item.branch && item.icon).map((item) => item.label);
    expect(withIcon).toEqual(
      expect.arrayContaining([
        "Tracker",
        "Add assistant",
        "notes.md",
        "a.md",
        "Work Owner",
        "open",
        "stuck",
        "x",
        "Add task",
        "t",
        "7 Change",
      ]),
    );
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
      <TaskPanel
        saved={linked}
        agents={[]}
        kept={{ get: () => undefined, set: noop }}
        onSave={vi.fn()}
        onAgent={noop}
        onFile={noop}
        onPull={noop}
        onClose={noop}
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
