import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  CampaignPull,
  CampaignSummary,
  CampaignTask,
  CustomAgentSummary,
  DesktopRun,
  OrchestrationChat,
} from "../../bridge/index.js";
import { generateAssistantHandle } from "../../bridge/index.js";
import { workOwnerIconUrl } from "../handle-icon.js";
import { CampaignCard, type CardTab } from "./campaign-card.js";
import { fileItems } from "./campaign-files.js";
import { CampaignHome, HomeRepository } from "./campaign-home.js";
import { CampaignList } from "./campaign-list.js";
import {
  type CampaignView,
  campaignViews,
  checkCounts,
  HOME_ROWS,
  homeRows,
  homeWaiting,
  isQuiet,
  matchingViews,
  provisionalTitle,
  pullStats,
  splitPulls,
  statText,
  stepMarks,
  taskBar,
  workspaceEntries,
} from "./campaign-model.js";
import { TaskView, taskChanges } from "./campaign-panel.js";
import { CampaignQuestions } from "./campaign-questions.js";
import { CreateCampaignDialog } from "./create-campaign.js";

const task = (id: string, change: Partial<CampaignTask["task"]> = {}): CampaignTask => ({
  digest: `${id}-1`,
  modified: "",
  task: { format: 1, id, title: id, status: "open", ...change } as CampaignTask["task"],
});
const summary = (id: string, change: Partial<CampaignSummary> = {}) =>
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
  }) as unknown as CampaignSummary;
const asked = { id: "q", question: "Right?", path: "specs/a.md", digest: "d", askedAt: "" };
const noop = () => {};
const handlers = {
  files: async () => [],
  onOwner: noop,
  onAgent: noop,
  onAssistant: noop,
  onNewAssistant: noop,
  onEditAssistant: noop,
  onArchiveAssistant: noop,
  onRestoreAssistant: noop,
  onItem: noop,
};
/** One tab of a campaign's card, as the person sees it. */
const cardTab = (
  view: CampaignView,
  tab: CardTab,
  props: Partial<Parameters<typeof CampaignCard>[0]> = {},
) => {
  const html = renderToStaticMarkup(
    <CampaignCard
      {...handlers}
      view={view}
      version={1}
      selected={undefined}
      disabled={false}
      open
      onToggle={noop}
      onOpen={noop}
      tab={tab}
      onTab={noop}
      subagents={false}
      onSubagents={noop}
      {...props}
    />,
  );
  const [, ...panels] = html.split("<div aria-labelledby=");
  return panels.find((panel) => !/^[^>]* hidden=""/.test(panel)) ?? "";
};
const list = (views: readonly CampaignView[], query = "") =>
  renderToStaticMarkup(
    <CampaignList
      {...handlers}
      views={views}
      error=""
      version={0}
      query={query}
      selected={undefined}
      disabled={false}
      onCreate={noop}
      onOpen={noop}
    />,
  );
/** The names of what a piece of a card lists, in order. */
const names = (html: string) =>
  [...html.matchAll(/campaign-row-name"[^>]*>([^<]*)</g)].map(([, name]) => name);

describe("the campaign list", () => {
  it("puts what needs the person first and keeps each agent with its campaign", () => {
    const owner = {
      id: "chat-1",
      state: "idle",
      run: { id: "owner-1", status: "idle", pending: [] },
      campaign: { id: "one" },
      workers: ["run-1"],
    } as unknown as OrchestrationChat;
    const run = {
      record: { id: "run-1", status: "completed" },
      label: "Writer",
    } as unknown as DesktopRun;
    const views = campaignViews(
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
    const [, one] = views;
    if (!one) throw new Error("no view");
    // The Work Owner always has a row; the agents it started show on request.
    expect(names(cardTab(one, "chats"))).toEqual(["Work Owner"]);
    expect(names(cardTab(one, "chats", { subagents: true }))).toHaveLength(2);
    // One that is shown, or needs the person, is never left out.
    const selected = { kind: "agent", campaignId: "one", runId: "run-1" } as const;
    expect(cardTab(one, "chats", { selected })).toContain('aria-current="true"');
    const asking = one.agents.map((agent) => ({ ...agent, state: "waiting" as const }));
    expect(names(cardTab({ ...one, agents: asking }, "chats"))).toHaveLength(2);
    // A campaign without a chat yet still offers its Work Owner.
    expect(names(cardTab(views[0] as CampaignView, "chats"))).toEqual(["Work Owner"]);
  });

  it("displays origami handle icons on subagents and a flag on the Work Owner", () => {
    const owner = {
      id: "chat-1",
      state: "idle",
      run: { id: "owner-1", status: "idle", pending: [] },
      campaign: { id: "one" },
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
    const views = campaignViews([summary("one")], [owner], [activeRun, archivedRun]);
    const [view] = views;
    if (!view) throw new Error("no view");
    // The archived one is chosen, which opens its group.
    const selected = { kind: "agent", campaignId: "one", runId: "run-done" } as const;
    const html = cardTab(view, "chats", { subagents: true, selected });
    const row = (name: string) =>
      html.split("<button").find((each) => each.includes(`>${name}<`)) ?? "";

    // Active and archived subagents both carry their origami icon and hover tooltip.
    expect(row("Test runner")).toContain('data-tooltip="humble-dragonfly"');
    expect(row("Test runner")).toContain('class="campaign-row-icon"');
    expect(row("Docs writer")).toContain('data-tooltip="calm-fox"');
    expect(row("Docs writer")).toContain('class="campaign-row-icon"');
    expect(html).not.toContain(">humble-dragonfly<");

    // The Work Owner shows its flag in the same place and has no handle name; its tooltip says
    // it waits on the subagent at work.
    expect(row("Work Owner")).toContain('data-tooltip="Monitoring 1 agent"');
    expect(workOwnerIconUrl).toBeTruthy();
    expect(row("Work Owner")).toContain('<img class="campaign-row-icon"');
    // The flag's own drawing, not one of the handles.
    expect(row("Work Owner")).toContain("4335");
  });

  it("finds a campaign by its name or by a task", () => {
    const views = campaignViews(
      [summary("Orders", { tasks: [task("Write rows")] }), summary("Login")],
      [],
      [],
    );
    const names = (query: string) => matchingViews(views, query).map((view) => view.summary.id);
    expect(names("order")).toEqual(["Orders"]);
    expect(names("ROWS")).toEqual(["Orders"]);
    expect(names("nothing")).toEqual([]);
  });

  it("names a campaign from the first line until the Work Owner does", () => {
    expect(provisionalTitle("  Export orders \nas CSV")).toBe("Export orders");
    expect(provisionalTitle("x".repeat(500)).length).toBeLessThan(200);
  });
});

describe("a campaign's card", () => {
  it("lists a campaign's assistants with their state, and never its archived ones", () => {
    const agent = (id: string, change: Partial<CustomAgentSummary> = {}) =>
      ({ id, name: id, revision: 1, archived: false, campaign: "one", ...change }) as const;
    const chat = {
      id: "chat-1",
      customAgentId: "Tracker",
      run: { id: "r", status: "waiting", pending: [{}] },
    } as unknown as OrchestrationChat;
    const views = campaignViews(
      [summary("one"), summary("two")],
      [chat],
      [],
      [agent("Tracker"), agent("Old", { archived: true }), agent("Else", { campaign: "two" })],
    );
    const [first] = views;
    expect(first?.summary.id).toBe("one");
    expect(first?.waiting).toBe(1);
    expect(isQuiet({ ...(first as CampaignView), waiting: 0 })).toBe(false);
    // A card of questions needs the person too.
    const asking = { ...chat, optionCards: [{ id: "c" }] } as unknown as OrchestrationChat;
    const [held] = campaignViews([summary("one")], [asking], [], [agent("Tracker")]);
    expect(held?.waiting).toBe(2);
    const idle = { ...asking, run: { id: "r", status: "idle", pending: [] } };
    const [open] = campaignViews(
      [summary("one")],
      [idle as unknown as OrchestrationChat],
      [],
      [agent("Tracker")],
    );
    expect(homeWaiting(open as CampaignView)).toMatchObject([{ label: "Tracker" }]);
    const tab = cardTab(first as CampaignView, "assistants");
    expect(tab.indexOf("New Assistant")).toBeLessThan(tab.indexOf("Tracker"));
    expect(names(tab)).toEqual(["Tracker"]);
    for (const action of ["Chat", "Edit", "Archive"])
      expect(tab).toContain(`aria-label="${action}"`);
    // Only Settings, Archive lists an archived assistant (REQ-016) and offers to restore it.
    expect(tab).not.toContain("Archived");
    expect(tab).not.toContain("Old");
    expect(tab).not.toContain("Restore");
    expect(cardTab(first as CampaignView, "chats")).toContain('aria-label="Tracker, Needs you"');
    expect(matchingViews(views, "else").map((view) => view.summary.id)).toEqual(["two"]);
  });

  it("sets an assistant's origami icon beside its working slot, not inside it", () => {
    const tracker = {
      id: "Tracker",
      name: "Tracker",
      revision: 1,
      archived: false,
      campaign: "one",
      handle: generateAssistantHandle([], () => 0),
    } as const;
    const [view] = campaignViews([summary("one")], [], [], [tracker]);
    const tab = cardTab(view as CampaignView, "assistants");
    // The slot is narrower than the icon, so an icon inside it spills over the name.
    expect(tab).toMatch(
      /<span class="agent-working-slot"[^>]*><\/span><img class="campaign-row-icon"[^>]*\/><span class="campaign-row-name"/,
    );
  });

  it("lists subagents whose work is over under Archived, and none that may need a look", () => {
    const archived = (
      status: string,
      tasks: readonly CampaignTask["task"]["status"][],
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
        campaign: { id: "one" },
        workers: ["run-1"],
      } as unknown as OrchestrationChat;
      const linked = tasks.map((state, index) =>
        task(`t${index}`, { status: state, agents: [{ id: "run-1", label: "Writer" }] }),
      );
      const [view] = campaignViews([summary("one", { tasks: linked })], [owner], [run]);
      // The Work Owner is never archived, and the subagent has one row in either place.
      expect(view?.agents.map(({ archived: over }) => over)).toEqual([
        undefined,
        expect.any(Boolean),
      ]);
      const tab = cardTab(view as CampaignView, "chats", { subagents: true });
      const over = tab.includes("Archived (1)");
      expect(names(tab)).toHaveLength(over ? 1 : 2);
      return over;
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

  it("shows a segment per step with the count, and one bar when there are many", () => {
    const steps = [{ text: "Read", done: true }, { text: "Write" }];
    expect(stepMarks({ steps })).toMatchObject({ next: "Write", count: "1/2" });
    const many = Array.from({ length: 20 }, (_, at) => ({ text: `${at}`, done: at < 5 }));
    expect(stepMarks({ steps: many })).toMatchObject({ boxes: [], count: "5/20", share: 0.25 });
    const [view] = campaignViews(
      [
        summary("one", {
          tasks: [
            task("t", { steps }),
            task("long", { steps: many }),
            task("stuck", { status: "blocked" }),
            task("over", { status: "done" }),
          ],
          unreadable: [{ id: "x", problem: "bad" }],
        }),
      ],
      [],
      [],
    );
    const tab = cardTab(view as CampaignView, "tasks");
    expect(names(tab)).toEqual(["stuck", "t", "long", "x"]);
    expect(tab).toContain('aria-label="t, 1 of 2 steps done, next: Write"');
    expect(tab.match(/class="campaign-step"/g)).toHaveLength(2);
    expect(tab.match(/data-done/g)).toHaveLength(1);
    expect(tab).toContain("inline-size:25%");
    expect(tab).toContain('aria-label="stuck, Blocked"');
    expect(tab).toContain("Finished (1)");
  });

  it("names each task's owner on its heading line, and nothing for an unowned one", () => {
    const bugs = { kind: "assistant", id: "bugs-1", label: "Bug Tracker" } as const;
    const [view] = campaignViews(
      [
        summary("one", {
          tasks: [
            task("mine", { owner: { kind: "work_owner" } }),
            task("theirs", { owner: bugs, steps: [{ text: "Read" }] }),
            task("run", { owner: { kind: "worker", id: "claude-7" } }),
            task("free"),
          ],
        }),
      ],
      [],
      [],
    );
    const tab = cardTab(view as CampaignView, "tasks");
    expect(tab.match(/class="campaign-row-owner"/g)).toHaveLength(3);
    expect(tab).toContain('title="Owner: Work Owner">Work Owner</span>');
    expect(tab).toContain('title="Owner: Bug Tracker">Bug Tracker</span>');
    expect(tab).toContain(">Subagent claude-7</span>");
    expect(tab).toContain(
      'aria-label="theirs, owned by Bug Tracker, 0 of 1 steps done, next: Read"',
    );
    expect(tab).toContain('aria-label="free"');
    // The owner sits inside the heading, beside the title, so a claim adds no line.
    expect(tab).toMatch(
      /campaign-box-heading"><span class="campaign-row-name">mine<\/span><span class="campaign-row-owner"/,
    );
  });

  it("shows checks passed of all, and says in words what a bar cannot", () => {
    const pull = (number: number, change: object) => ({
      repository: "acme/shop",
      number,
      title: "Change",
      state: "open",
      ...change,
    });
    const checks = { state: "failure", total: 15, failed: 2, pending: 8 };
    expect(checkCounts({ checks } as CampaignPull)).toEqual({ passed: 5, total: 15 });
    expect(checkCounts({})).toBeUndefined();
    const [view] = campaignViews(
      [
        summary("one", {
          pullRequests: [
            pull(7, { checks }),
            pull(8, { checks: { state: "pending", total: 4, failed: 0, pending: 1 } }),
            pull(9, { state: "merged" }),
          ],
        } as unknown as Partial<CampaignSummary>),
      ],
      [],
      [],
    );
    const tab = cardTab(view as CampaignView, "pulls");
    expect(names(tab)).toEqual(["#7 Change", "#8 Change"]);
    expect(tab).toContain('aria-label="#7 Change, Checks failed, 5 of 15 checks passed"');
    expect(tab).toContain(">Checks failed 5/15<");
    expect(tab).toContain(">3/4<");
    expect(tab).toContain("Closed (1)");
    const [none] = campaignViews([summary("one")], [], []);
    expect(cardTab(none as CampaignView, "pulls")).toContain("No pull requests yet");
  });

  it("shows only its name, and what needs the person, while it is collapsed", () => {
    const [view] = campaignViews([summary("one", { questions: [asked] })], [], []);
    const html = list([view as CampaignView]);
    expect(html).toContain('aria-label="one, Needs you"');
    expect(html).toContain('aria-label="Expand"');
    expect(html).not.toContain('role="tablist"');
  });

  it("puts a campaign with nothing going on in Quiet, and none that needs a look", () => {
    const done = task("t", { status: "done" });
    const views = (change: Partial<CampaignSummary>) =>
      campaignViews([summary("one", { tasks: [done], ...change })], [], []);
    const resting = (change: Partial<CampaignSummary>) => list(views(change)).includes("Quiet (1)");
    expect(resting({})).toBe(true);
    expect(list(views({}))).not.toContain("campaign-card");
    for (const busy of [
      { tasks: [done, task("u")] },
      { questions: [asked] },
      { unreadable: [{ id: "x", problem: "bad" }] },
      { problem: "gone" },
      { briefing: "waiting" as const },
      { reviewing: true },
    ])
      expect(resting(busy)).toBe(false);
    const [view] = views({});
    if (!view) throw new Error("no view");
    const agents = [{ id: "a", label: "Work Owner", state: "working" as const }];
    expect(isQuiet({ ...view, agents })).toBe(false);
    // A search shows what it found, not a closed group.
    expect(list([view], "one")).toContain('aria-label="one"');
    // One the person archived is not listed: only Settings, Archive lists it (REQ-016).
    expect(list(views({ archived: true }))).not.toContain("Archived");
    expect(list(views({ archived: true }))).not.toContain("Reopen");
  });

  it("lists files and folders, with Loading for a folder not read yet", () => {
    const folders = new Map([
      [
        "",
        [
          { path: "docs", directory: true, modified: "" },
          { path: "notes.md", directory: false, modified: "" },
        ],
      ],
      ["docs", [{ path: "docs/deep", directory: true, modified: "" }]],
    ]);
    const items = fileItems(folders);
    expect(items?.map(({ id, label, branch }) => [id, label, branch])).toEqual([
      ["docs", "docs", true],
      ["notes.md", "notes.md", false],
    ]);
    expect(items?.[0]?.children?.[0]).toMatchObject({ label: "deep", children: undefined });
    expect(fileItems(new Map())).toBeUndefined();
    const [view] = campaignViews([summary("one", { problem: "The folder is gone." })], [], []);
    expect(cardTab(view as CampaignView, "workspace")).toContain("The folder is gone.");
  });

  it("leaves the tasks folder out of the workspace", () => {
    const entries = [
      { path: "tasks", directory: true, modified: "" },
      { path: "notes.md", directory: false, modified: "" },
    ];
    expect(workspaceEntries("", entries).map((entry) => entry.path)).toEqual(["notes.md"]);
  });

  it("offers Create Campaign before there is one, and hides on a search without a match", () => {
    expect(list([])).toContain("Create Campaign");
    expect(list([], "x")).toBe("");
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

  it("shows a saved task's owner, and says when no agent owns it", () => {
    const view = (saved: CampaignTask | undefined) =>
      renderToStaticMarkup(
        <TaskView
          saved={saved}
          agents={[]}
          kept={{ get: () => undefined, set: noop }}
          onSave={vi.fn()}
          onAgent={noop}
          onFile={noop}
          onPull={noop}
        />,
      );
    expect(view(task("t", { owner: { kind: "assistant", id: "a-1", label: "Docs" } }))).toContain(
      "<dt>Owner</dt><dd>Docs</dd>",
    );
    expect(view(task("t"))).toContain("<dt>Owner</dt><dd>No agent</dd>");
    expect(view(undefined)).not.toContain("<dt>Owner</dt>");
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
      <CampaignQuestions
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
    <CreateCampaignDialog
      projects={[]}
      initialProject={undefined}
      defaults={{ autonomy: "pull_request", dailyMinutes: null }}
      onCreate={vi.fn()}
      onOpenProject={noop}
      onClose={noop}
    />,
  );
  expect(html).toContain("Add Project");
  expect(html).not.toContain("Open Project");
});

describe("Campaign Home", () => {
  const NOW = Date.parse("2026-12-23T12:00:00Z");
  const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
  const pull = (number: number, change: Partial<CampaignPull> = {}) =>
    ({
      repository: "acme/shop",
      number,
      title: `Change ${number}`,
      state: "open",
      updatedAt: hoursAgo(1),
      ...change,
    }) as CampaignPull;
  const home = (change: Partial<CampaignSummary> = {}, view: Partial<CampaignView> = {}) => {
    const [made] = campaignViews([summary("Orders", change)], [], []);
    if (!made) throw new Error("no view");
    return renderToStaticMarkup(
      <CampaignHome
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

  it("names a task's owner beside its progress", () => {
    const steps = [{ text: "Read", done: true }, { text: "Write" }];
    const html = home({
      tasks: [
        task("Write rows", { steps, owner: { kind: "work_owner" } }),
        task("Free", { steps }),
      ],
    });
    expect(html).toContain("1 of 2 steps done, owned by Work Owner");
    expect(html.match(/owned by/g)).toHaveLength(1);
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

  it("says so in each part of a campaign that has nothing yet, and keeps its Work Owner", () => {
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
    const trackerHandle = generateAssistantHandle([], () => 0);
    const writerHandle = { name: "humble-dragonfly", animal: "dragonfly", color: "red" } as const;
    const agent = {
      id: "Tracker",
      name: "Tracker",
      revision: 1,
      archived: false,
      handle: trackerHandle,
    };
    const view = {
      owner: { id: "chat-owner", run: { id: "owner", status: "idle", pending: [] } } as never,
      agents: [
        { id: "owner", label: "Work Owner", state: "waiting" as const },
        { id: "run", label: "Writer", state: "working" as const, handle: writerHandle },
      ],
      assistants: [
        { agent: { ...agent, campaign: "Orders" }, state: "waiting" as const },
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
    const rows = html.split('<li class="campaign-home-row">').slice(1);
    const rowsFor = (label: string) => rows.filter((row) => row.includes(`>${label}<`));
    // Both Needs You and Agents draw the Work Owner flag, and subagents/assistants draw their handle icons.
    expect(rowsFor("Work Owner")).toHaveLength(2);
    for (const row of rowsFor("Work Owner")) {
      expect(row).toContain('class="campaign-row-icon"');
      expect(row).toContain("4335");
    }
    expect(rowsFor("Writer")[0]).toContain('class="campaign-row-icon"');
    expect(rowsFor("Writer")[0]).toContain('data-tooltip="humble-dragonfly"');
    expect(rowsFor("Tracker")[0]).toContain('class="campaign-row-icon"');
    expect(rowsFor("Tracker")[0]).toContain(`data-tooltip="${trackerHandle.name}"`);
  });
});

describe("the Work Owner's activity diamond", () => {
  // Each case builds its own owner and runs, so the cases do not depend on their order.
  const owner = (status: string) =>
    ({
      id: "chat-1",
      run: { id: "owner-1", status, pending: [] },
      campaign: { id: "one" },
      workers: ["run-a", "run-b"],
    }) as unknown as OrchestrationChat;
  const worker = (id: string, status: string) =>
    ({ record: { id, status }, view: { id, status, pending: [] } }) as unknown as DesktopRun;
  const view = (ownerStatus: string, a: string, b: string) => {
    const [made] = campaignViews(
      [summary("one")],
      [owner(ownerStatus)],
      [worker("run-a", a), worker("run-b", b)],
    );
    if (!made) throw new Error("no view");
    return made;
  };
  const ownerRow = (made: CampaignView) =>
    cardTab(made, "chats")
      .split("<button")
      .find((each) => each.includes(">Work Owner<")) ?? "";
  const homeRow = (made: CampaignView) =>
    renderToStaticMarkup(
      <CampaignHome
        view={made}
        now={Date.parse("2026-12-23T12:00:00Z")}
        onOwner={noop}
        onAgent={noop}
        onAssistant={noop}
        onItem={noop}
      />,
    )
      .split('<li class="campaign-home-row">')
      .find((each) => each.includes(">Work Owner<")) ?? "";

  it("shows while idle with agents at work, and names how many", () => {
    const row = ownerRow(view("idle", "running", "queued"));
    expect(row).toContain('data-working=""');
    expect(row).toContain('data-activity="monitoring"');
    expect(row).toContain('data-tooltip="Monitoring 2 agents"');
    expect(row).toContain('aria-label="Work Owner, Monitoring 2 agents"');
  });

  it("is hidden once its agents end", () => {
    const row = ownerRow(view("idle", "finished", "cancelled"));
    expect(row).not.toContain("data-working");
    expect(row).not.toContain("data-tooltip");
    expect(row).toContain('aria-label="Work Owner"');
  });

  it("says Working in its detail while its own turn runs, so the tooltip does not repeat it", () => {
    const row = ownerRow(view("running", "running", "finished"));
    expect(row).toContain('data-activity="working"');
    expect(row).toContain(">Working<");
    expect(row).not.toContain("data-tooltip");
  });

  it("on Home, is a focusable icon whose tooltip names the activity", () => {
    const row = homeRow(view("idle", "running", "finished"));
    expect(row).toContain('data-activity="monitoring"');
    expect(row).toContain('role="img"');
    expect(row).toContain('aria-label="Monitoring 1 agent"');
    expect(row).toContain('data-tooltip="Monitoring 1 agent"');
    expect(row).toContain('tabindex="0"');
    const idle = homeRow(view("idle", "finished", "finished"));
    expect(idle).not.toContain("data-working");
    expect(idle).not.toContain("tabindex");
  });

  it("shows on an assistant that waits on the agents it dispatched", () => {
    const assistant = {
      id: "agent-1",
      name: "Reviewer",
      revision: 1,
      archived: false,
      campaign: "one",
    } as CustomAgentSummary;
    const chat = {
      kind: "relay",
      customAgentId: "agent-1",
      conversationId: "conv-1",
      run: { id: "assistant-run", status: "idle", pending: [] },
    } as unknown as OrchestrationChat;
    const helper = {
      record: { id: "helper", status: "running" },
      relay: { conversationId: "conv-1" },
    } as unknown as DesktopRun;
    const [made] = campaignViews([summary("one")], [chat], [helper], [assistant]);
    if (!made) throw new Error("no view");
    const row =
      cardTab(made, "chats")
        .split("<button")
        .find((each) => each.includes(">Reviewer<")) ?? "";
    expect(row).toContain('data-activity="monitoring"');
    expect(row).toContain('data-tooltip="Monitoring 1 agent"');
  });
});
