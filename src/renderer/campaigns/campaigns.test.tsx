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
import { SUBAGENT_ARROW } from "../chat-history-model.js";
import campaignIconUrl from "../handle-icons/campaign.png";
import { CampaignCard } from "./campaign-card.js";
import { CampaignHome } from "./campaign-home.js";
import { CampaignList } from "./campaign-list.js";
import {
  type CampaignRow,
  type CampaignView,
  campaignViews,
  checkCounts,
  homeWaiting,
  matchingViews,
  provisionalTitle,
  pullStats,
  splitPulls,
  statText,
  stepMarks,
  taskBar,
  workerCampaign,
  workspaceEntries,
} from "./campaign-model.js";
import { TaskDialog, taskChanges } from "./campaign-panel.js";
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
    rules: [],
    ruleHistory: [],
    ruleProposals: [],
    pullRequests: [],
    ...change,
  }) as unknown as CampaignSummary;
const asked = { id: "q", question: "Right?", path: "specs/a.md", digest: "d", askedAt: "" };
const noop = () => {};
const handlers = {
  onOwner: noop,
  onAgent: noop,
  onAssistant: noop,
  onNewAssistant: noop,
  onNewSideChat: noop,
  onItem: noop,
};
/** The parts of a campaign's accordion under its header, as the person sees them. */
type Part = "Chat" | "Assistants" | "Pull Requests" | "Tasks";
/** One part of a campaign's accordion: a heading and its rows up to the next heading. */
const cardTab = (
  view: CampaignView,
  part: Part,
  props: Partial<Parameters<typeof CampaignCard>[0]> & { subagents?: boolean } = {},
) => {
  const { subagents = false, ...rest } = props;
  const html = renderToStaticMarkup(
    <CampaignCard
      {...handlers}
      view={view}
      selected={undefined}
      disabled={false}
      open
      onToggle={noop}
      rowOpen={() => subagents}
      onRow={noop}
      {...rest}
    />,
  );
  const [, ...sections] = html.split('class="campaign-section"');
  return (
    sections.find((each) =>
      each.includes(`class="campaign-section-label cds--accordion__title">${part}<`),
    ) ?? ""
  );
};
const list = (views: readonly CampaignView[], query = "") =>
  renderToStaticMarkup(
    <CampaignList
      {...handlers}
      views={views}
      error=""
      query={query}
      selected={undefined}
      disabled={false}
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
      ["one", 0],
      ["two", 1],
    ]);
    expect(views[0]?.agents).toHaveLength(2);
    expect(views[1]?.agents).toEqual([]);
    const [one, two] = views;
    if (!one || !two) throw new Error("no view");
    // Main Chat comes first inside Chat. Subagents are omitted from the sidebar.
    const agents = cardTab(one, "Chat");
    expect(agents).not.toContain(">Campaign Manager<");
    expect(names(agents)).toEqual(["Main Chat"]);
    expect(agents).not.toContain('aria-label="Subagents of Campaign Manager"');
    expect(agents).not.toContain("campaign-row-arrow");
    expect(agents).not.toContain("Expand Campaign Manager");
    // Main Chat is available even before the first conversation.
    const none = cardTab(two, "Chat");
    expect(names(none)).toEqual(["Main Chat"]);
    expect(none).not.toContain("Subagents of Campaign Manager");
  });

  it("omits the Work Owner's subagents from the sidebar card while preserving their handle metadata in campaignViews", () => {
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
    expect(view.agents.find((a) => a.id === "run-active")?.handle?.name).toBe("humble-dragonfly");
    expect(view.agents.find((a) => a.id === "run-done")?.handle?.name).toBe("calm-fox");
    const html = cardTab(view, "Chat", { subagents: true });
    expect(names(html)).toEqual(["Main Chat"]);
    expect(SUBAGENT_ARROW).toBe("↳");
    expect(html).not.toContain(">Campaign Manager<");
    expect(html).not.toContain(campaignIconUrl);
    expect(list(views)).toContain(campaignIconUrl);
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
    const tab = cardTab(first as CampaignView, "Assistants");
    // A Carbon heading has one toggle. Add is a separate sibling action.
    expect(tab).toMatch(
      /<h4 class="campaign-section-title"><button type="button" class="campaign-section-toggle cds--accordion__heading" aria-expanded="true" aria-controls="[^"]+"><span id="[^"]+" class="campaign-section-label cds--accordion__title">Assistants<\/span><span class="campaign-row-icon" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span><\/button><\/h4><button[^>]*class="campaign-section-add"/,
    );
    const card = renderToStaticMarkup(
      <CampaignCard
        {...handlers}
        view={first as CampaignView}
        selected={undefined}
        disabled={false}
        open
        onToggle={noop}
        rowOpen={() => false}
        onRow={noop}
      />,
    );
    expect(card).toMatch(/class="campaign-toggle"[^>]*><svg[^>]*class="cds--accordion__arrow"/);
    expect(card.match(/class="cds--accordion__arrow"/g)).toHaveLength(1);
    expect(tab).toContain('aria-label="New Assistant"');
    expect(tab.indexOf("New Assistant")).toBeLessThan(tab.indexOf("Tracker"));
    expect(names(tab)).toEqual(["Tracker"]);
    // Only Settings, Archive lists an archived assistant (REQ-016) and offers to restore it.
    expect(tab).not.toContain("Archived");
    expect(tab).not.toContain("Old");
    expect(tab).not.toContain("Restore");
    expect(tab).toContain('aria-label="Tracker, Needs you"');
    expect(matchingViews(views, "else").map((view) => view.summary.id)).toEqual(["two"]);
  });

  it("sets each row's icon and name in their own columns, with no slot kept for activity", () => {
    const tracker = {
      id: "Tracker",
      name: "Tracker",
      revision: 1,
      archived: false,
      campaign: "one",
      handle: generateAssistantHandle([], () => 0),
    } as const;
    const orchestrator = { ...tracker, id: "o", name: "Orchestrator" };
    const pull = { repository: "a/b", number: 4, title: "Fix", state: "open" };
    const [view] = campaignViews(
      [summary("one", { tasks: [task("t")], pullRequests: [pull] as never })],
      [],
      [],
      [tracker, orchestrator],
    );
    const html = renderToStaticMarkup(
      <CampaignCard
        {...handlers}
        view={view as CampaignView}
        selected={undefined}
        disabled={false}
        open
        onToggle={noop}
        rowOpen={() => false}
        onRow={noop}
      />,
    );
    // Every row, the header too: the icon (mountain-and-flag for the header, empty for a task),
    // then the name. Activity shows on the name itself, so no row keeps an empty place for it.
    expect(html).not.toContain("agent-working-slot");
    const columns =
      /<button[^>]*>(?:<span class="campaign-box-heading">)?<span class="campaign-row-icon" aria-hidden="true">(<svg|<img|<\/span>)/g;
    expect([...html.matchAll(columns)].map(([, icon]) => icon)).toEqual([
      "<img", // Campaign
      "<svg", // Main Chat before the first conversation
      "<img", // Orchestrator
      "<img", // Tracker
      "<svg", // Pull request
      "</span>",
    ]);
    // The Orchestrator comes first among the assistants.
    expect(names(cardTab(view as CampaignView, "Assistants"))).toEqual(["Orchestrator", "Tracker"]);
  });

  it("drops subagents whose work is over, and none that may need a look", () => {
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
      // The Work Owner is never archived; the subagent is listed only while its work goes on.
      expect(view?.agents.map(({ archived: over }) => over)).toEqual([
        undefined,
        expect.any(Boolean),
      ]);
      const tab = cardTab(view as CampaignView, "Chat", { subagents: true });
      const over = view?.agents[1]?.archived === true;
      expect(names(tab)).toEqual(["Main Chat"]);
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
    const tab = cardTab(view as CampaignView, "Tasks");
    // A done one drops off; there is no Finished group.
    expect(names(tab)).toEqual(["stuck", "t", "long", "x"]);
    expect(tab).toContain('aria-label="t, 1 of 2 steps done, next: Write"');
    expect(tab.match(/class="campaign-step"/g)).toHaveLength(2);
    expect(tab.match(/data-done/g)).toHaveLength(1);
    expect(tab).toContain("inline-size:25%");
    expect(tab).toContain('aria-label="stuck, Blocked"');
    expect(tab).toContain(">Blocked<");
    expect(tab).toContain(">1/2<");
    expect(tab).not.toContain("Finished");
    // The heading's + makes a new task.
    expect(tab).toContain('aria-label="New Task"');
  });

  it("names each task's owner in its name and its tooltip, and nothing for an unowned one", () => {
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
    const tab = cardTab(view as CampaignView, "Tasks");
    // The row shows the title and the steps only, so a claim never moves it.
    expect(tab).not.toContain("campaign-row-owner");
    expect(tab).toContain('aria-label="mine, owned by Work Owner"');
    expect(tab).toContain("Owner: Bug Tracker");
    expect(tab).toContain('title="run&#x0A;Owner: Subagent claude-7"'.replace("&#x0A;", "\n"));
    expect(tab).toContain(
      'aria-label="theirs, owned by Bug Tracker, 0 of 1 steps done, next: Read"',
    );
    expect(tab).toContain('aria-label="free"');
    expect(tab).toContain('title="free"');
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
    const tab = cardTab(view as CampaignView, "Pull Requests");
    // A merged one drops off; there is no Closed group.
    expect(names(tab)).toEqual(["#7 Change", "#8 Change"]);
    expect(tab).toContain('aria-label="#7 Change, Checks failed, 5 of 15 checks passed"');
    expect(tab).toContain(">Checks failed 5/15<");
    expect(tab).toContain(">3/4<");
    expect(tab).not.toContain("Closed");
    expect(tab).not.toContain("New ");
    const [none] = campaignViews([summary("one")], [], []);
    expect(cardTab(none as CampaignView, "Pull Requests")).toContain("No open pull requests");
    expect(cardTab(none as CampaignView, "Tasks")).toContain("No open tasks");
  });

  it("starts open, and shows only its name and what needs the person while it is collapsed", () => {
    const [view] = campaignViews([summary("one", { questions: [asked] })], [], []);
    const html = list([view as CampaignView]);
    expect(html).toContain('aria-label="one, Open Campaign Home" aria-description="Needs you"');
    expect(html).toContain('aria-label="Collapse one"');
    expect(html).not.toContain(">Campaign Manager<");
    expect(html).not.toContain('role="tablist"');
    const header = renderToStaticMarkup(
      <CampaignCard
        {...handlers}
        view={view as CampaignView}
        selected={undefined}
        disabled={false}
        open={false}
        onToggle={noop}
        rowOpen={() => false}
        onRow={noop}
      />,
    );
    expect(header).toContain('aria-label="Expand one"');
    expect(header).toContain('aria-expanded="false"');
    expect(header).not.toContain("campaign-card-body");
  });

  it("points each disclosure button only at a list that is drawn, and groups its parts without landmarks", () => {
    const owner = {
      id: "chat-1",
      run: { id: "chat-1", status: "idle", pending: [] },
      campaign: { id: "one" },
      workers: ["run-1"],
    } as unknown as OrchestrationChat;
    const run = {
      record: { id: "run-1", status: "running" },
      view: { id: "run-1", status: "running", pending: [] },
    } as unknown as DesktopRun;
    const [view] = campaignViews([summary("one")], [owner], [run]);
    const draw = (open: boolean) =>
      renderToStaticMarkup(
        <CampaignCard
          {...handlers}
          view={view as CampaignView}
          selected={undefined}
          disabled={false}
          open
          onToggle={noop}
          rowOpen={() => open}
          onRow={noop}
        />,
      );
    const controls = (html: string, name: string) =>
      new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`).exec(html)?.[0] ?? "";
    const open = draw(true);
    // Subagents are omitted from the sidebar card.
    expect(open).not.toContain('aria-label="Subagents of Campaign Manager"');
    expect(open).not.toContain("Expand Campaign Manager");
    // The header's chevron names the body, which is always drawn while the campaign is open.
    const body = /aria-controls="([^"]+)"/.exec(controls(open, "Collapse one"))?.[1];
    expect(open).toContain(`class="campaign-card-body" id="${body}"`);
    // Parts are groups, not one region landmark each.
    expect(open).not.toContain("<section");
    // Chat, Side Chats, Assistants, Pull Requests and Tasks.
    expect(open.match(/role="group" aria-labelledby="/g)).toHaveLength(5);
  });

  it("folds each section from its header, hides selected rows when closed, and names only what is drawn", () => {
    const tracker = {
      id: "Tracker",
      name: "Tracker",
      revision: 1,
      archived: false,
      campaign: "one",
    } as const;
    const pulls = [3, 4].map((number) => ({
      repository: "a/b",
      number,
      title: `Change ${number}`,
      state: "open",
    }));
    const [view] = campaignViews(
      [summary("one", { tasks: [task("Write"), task("Ship")], pullRequests: pulls as never })],
      [],
      [],
      [tracker],
    );
    const sections: string[] = [];
    const draw = (folded: readonly string[], selected?: CampaignRow) =>
      renderToStaticMarkup(
        <CampaignCard
          {...handlers}
          view={view as CampaignView}
          selected={selected}
          disabled={false}
          open
          onToggle={noop}
          rowOpen={() => false}
          onRow={noop}
          sectionOpen={(section: string) => {
            sections.push(section);
            return !folded.includes(section);
          }}
          onSection={noop}
        />,
      );
    const toggle = (html: string, label: string) =>
      new RegExp(
        `<button type="button" class="campaign-section-toggle cds--accordion__heading"[^>]*>(?:(?!</button>).)*>${label}</span>`,
      ).exec(html)?.[0] ?? "";
    // Every section starts open and names the rows it draws.
    const open = draw([]);
    expect([...new Set(sections)].sort()).toEqual([
      "assistants",
      "chat",
      "pulls",
      "sides",
      "tasks",
    ]);
    for (const label of ["Chat", "Assistants", "Pull Requests", "Tasks"]) {
      const button = toggle(open, label);
      expect(button).toContain('aria-expanded="true"');
      const id = /aria-controls="([^"]+)"/.exec(button)?.[1];
      expect(open).toContain(`class="campaign-section-body" id="${id}"`);
    }
    expect(names(open)).toEqual(
      expect.arrayContaining(["Tracker", "#3 Change 3", "#4 Change 4", "Write", "Ship"]),
    );
    // Closed, a section draws nothing under its header and names nothing.
    const closed = draw(["assistants", "pulls", "tasks"]);
    for (const label of ["Assistants", "Pull Requests", "Tasks"]) {
      expect(toggle(closed, label)).toContain('aria-expanded="false"');
      expect(toggle(closed, label)).not.toContain("aria-controls");
    }
    expect(names(closed)).toContain("Main Chat");
    const allClosed = draw(["chat", "pulls", "tasks"]);
    expect(toggle(allClosed, "Chat")).toContain('aria-expanded="false"');
    expect(toggle(allClosed, "Chat")).not.toContain("aria-controls");
    expect(allClosed).not.toContain("campaign-section-body");
    expect(allClosed).not.toContain("Main Chat");
    expect(closed).not.toContain("No open");
    for (const name of ["Tracker", "#3 Change 3", "Write"])
      expect(names(closed)).not.toContain(name);
    // A closed section hides its rows even when one of them is currently shown.
    const shown = draw(["pulls", "tasks"], { kind: "task", campaignId: "one", taskId: "Ship" });
    expect(names(shown)).not.toContain("Ship");
    expect(names(shown)).not.toContain("Write");
    expect(toggle(shown, "Tasks")).toContain('aria-expanded="false"');
    expect(toggle(shown, "Tasks")).not.toContain("aria-controls");
    const pull = draw(["pulls"], { kind: "pull", campaignId: "one", number: 4 });
    expect(names(pull)).not.toContain("#4 Change 4");
    expect(names(pull)).not.toContain("#3 Change 3");
    const assistant = draw(["assistants"], {
      kind: "assistant",
      campaignId: "one",
      assistantId: "Tracker",
    });
    expect(names(assistant)).not.toContain("Tracker");
  });

  it("drops all tasks and unreadable task files from a folded Tasks section, including the selected task", () => {
    const [view] = campaignViews(
      [
        summary("one", {
          tasks: [task("Write"), task("Ship")],
          unreadable: [{ id: "broken", problem: "Not valid YAML" }],
        }),
      ],
      [],
      [],
    );
    const draw = (folded: boolean) =>
      cardTab(view as CampaignView, "Tasks", {
        selected: { kind: "task", campaignId: "one", taskId: "Ship" },
        sectionOpen: (section) => !(folded && section === "tasks"),
      });
    // Open, it lists every task and the file it cannot read.
    expect(names(draw(false))).toEqual(["Write", "Ship", "broken"]);
    expect(draw(false)).toContain(">Unreadable<");
    // Folded, everything under Tasks is hidden, including the selected task.
    expect(names(draw(true))).toEqual([]);
    expect(draw(true)).not.toContain("Unreadable");
  });

  it("keeps the rows that wait on the person in a folded Assistants section, as a closed row does", () => {
    const assistant = (id: string, name: string, state: "idle" | "waiting") => ({
      agent: { id, name, revision: 1, archived: false, campaign: "one" },
      state,
    });
    const view = {
      summary: summary("one"),
      owner: { id: "owner", run: { id: "owner" }, workers: [] },
      agents: [
        { id: "owner", label: "Work Owner", state: "idle" },
        { id: "asker", label: "Asker", state: "waiting", startedBy: "bugs" },
        { id: "quiet", label: "Quiet one", state: "idle", startedBy: "bugs" },
      ],
      assistants: [
        assistant("bugs", "Bug Tracker", "idle"),
        assistant("ask", "Asking", "waiting"),
        assistant("calm", "Calm", "idle"),
      ],
      sideChats: [],
      waiting: 2,
      held: false,
    } as unknown as CampaignView;
    const draw = (rowsOpen: boolean, folded: boolean) =>
      cardTab(view, "Assistants", {
        subagents: rowsOpen,
        sectionOpen: (section) => !(folded && section === "assistants"),
      });
    expect(names(draw(false, false))).toEqual(["Bug Tracker", "Asking", "Calm"]);
    // The state word, which a narrow sidebar hides, is in the waiting assistant's name and tooltip too.
    const button =
      draw(false, false)
        .split("<button")
        .find((each) => each.includes(">Asking<")) ?? "";
    expect(button).toContain('aria-label="Asking, Needs you"');
    expect(button).toMatch(/data-tooltip="Needs you( · [^"]+)?"/);
    // Folded, it keeps assistants that wait or have waiting subagents, without listing subagents.
    for (const rowsOpen of [false, true])
      expect(names(draw(rowsOpen, true))).toEqual(["Bug Tracker", "Asking"]);
    expect(draw(false, true)).toContain('aria-expanded="false"');
  });

  it("shows on the header, before its chevron, that the campaign waits on the person or its day is used up", () => {
    const header = (view: CampaignView) => {
      const html = renderToStaticMarkup(
        <CampaignCard
          {...handlers}
          view={view}
          selected={undefined}
          disabled={false}
          open={false}
          onToggle={noop}
          rowOpen={() => false}
          onRow={noop}
        />,
      );
      return html.slice(0, html.indexOf("campaign-reveal"));
    };
    const [asking] = campaignViews([summary("one", { questions: [asked] })], [], []);
    const waits = header(asking as CampaignView);
    expect(waits).toContain('aria-label="one, Open Campaign Home" aria-description="Needs you"');
    expect(waits).toMatch(
      /<span class="campaign-attention" aria-hidden="true">Needs you<\/span><\/button><button[^>]*class="campaign-toggle"/,
    );
    const [calm] = campaignViews([summary("one")], [], []);
    const used = header({ ...(calm as CampaignView), held: true });
    expect(used).toContain('aria-description="Daily limit reached"');
    expect(used).toContain('<span class="campaign-attention" aria-hidden="true">Limit</span>');
    expect(header(calm as CampaignView)).not.toContain("campaign-attention");
  });

  it("keeps every non-archived campaign in place with no Quiet group until archived", () => {
    const done = task("t", { status: "done" });
    const views = (change: Partial<CampaignSummary>) =>
      campaignViews([summary("one", { tasks: [done], ...change })], [], []);
    const rendered = list(views({}));
    expect(rendered).toContain("campaign-card");
    expect(rendered).toContain('aria-label="one"');
    expect(rendered).not.toContain("Quiet");
    // A search still finds the campaign directly.
    expect(list(views({}), "one")).toContain('aria-label="one"');
    // One the person archived is not listed: only Settings, Archive lists it (REQ-016).
    expect(list(views({ archived: true }))).not.toContain("campaign-card");
    expect(list(views({ archived: true }))).not.toContain("Archived");
    expect(list(views({ archived: true }))).not.toContain("Reopen");
  });

  it("says when its folder cannot be read, and lists no workspace files", () => {
    const views = campaignViews([summary("one", { problem: "The folder is gone." })], [], []);
    const html = list(views);
    expect(html).toContain("The folder is gone.");
    // Its Workspace tab beside the chat lists the files; the sidebar does not.
    expect(html).not.toContain('role="tree"');
    expect(html).not.toContain("Workspace");
  });

  it("leaves the tasks folder out of the workspace", () => {
    const entries = [
      { path: "tasks", directory: true, modified: "" },
      { path: "notes.md", directory: false, modified: "" },
    ];
    expect(workspaceEntries("", entries).map((entry) => entry.path)).toEqual(["notes.md"]);
  });

  it("marks a row with an unread reply after its name, and spotlights the names of work that runs", () => {
    const owner = {
      id: "chat-1",
      run: { id: "chat-1", status: "idle", pending: [] },
      campaign: { id: "one" },
      workers: [],
    } as unknown as OrchestrationChat;
    const checks = { state: "pending", total: 4, failed: 0, pending: 1 };
    const views = campaignViews(
      [
        summary("one", {
          tasks: [
            task("going", { status: "in_progress", agents: [{ id: "run-1" }] }),
            task("left", { status: "in_progress", steps: [{ text: "a" }] }),
            task("resting"),
          ],
          pullRequests: [
            { repository: "a/b", number: 3, title: "Checking", state: "open", checks },
            { repository: "a/b", number: 4, title: "Settled", state: "open" },
          ] as never,
        }),
      ],
      [owner],
      [
        {
          record: { id: "run-1", status: "running" },
          view: { id: "run-1", status: "running", pending: [] },
        } as unknown as DesktopRun,
      ],
    );
    const unread = renderToStaticMarkup(
      <CampaignList
        {...handlers}
        views={views}
        error=""
        query=""
        unread={{ "chat-1": 1 }}
        selected={undefined}
        disabled={false}
      />,
    );
    // The Work Owner’s unread reply is marked on Main Chat.
    expect(unread).toMatch(
      /aria-label="Main Chat" aria-description="Unread"[^>]*>.*?>Main Chat<\/span><svg class="campaign-unread" viewBox="0 0 6 6" aria-hidden="true" focusable="false"><circle cx="3" cy="3" r="3"><\/circle><\/svg>/,
    );
    expect(unread.match(/class="campaign-unread"/g)).toHaveLength(1);
    // The dot is drawn, not written: no "!" or other text for a screen reader to read twice.
    expect(unread).not.toContain(">!<");
    const read = list(views);
    expect(read).not.toContain("campaign-unread");
    // Each pull request and task shows its own work on its name. The campaign is open, so its
    // header shows none of it.
    const spot = (html: string, name: string) =>
      new RegExp(`<span class="campaign-row-name"([^>]*)>${name}<`).exec(html)?.[1] ?? "none";
    expect(read).not.toContain("agent-working-slot");
    expect(spot(read, "one")).toBe("");
    expect(spot(read, "#3 Checking")).toBe(' data-spotlight="own"');
    expect(spot(read, "#4 Settled")).toBe("");
    expect(spot(read, "going")).toBe(' data-spotlight="own"');
    // In progress with no agent at work: its name stays still and its task bar does not pulse.
    expect(spot(read, "left")).toBe("");
    expect(read.split("<button").find((each) => each.includes(">left<"))).not.toContain(
      "data-pulse",
    );
    expect(spot(read, "resting")).toBe("");
    // Subagents are omitted from the sidebar card.
    expect(read).not.toContain('aria-label="Subagents of Campaign Manager"');
  });

  it("omits the duplicate Create Campaign button from the list and hides on a search without a match", () => {
    expect(list([])).not.toContain("Create Campaign");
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
        <TaskDialog
          saved={saved}
          agents={[]}
          kept={{ get: () => undefined, set: noop }}
          onSave={vi.fn()}
          onAgent={noop}
          onFile={noop}
          pullRequests={[]}
          openLink={vi.fn()}
          onClose={noop}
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
      <TaskDialog
        saved={linked}
        agents={[]}
        kept={{ get: () => undefined, set: noop }}
        onSave={vi.fn()}
        onAgent={noop}
        onFile={noop}
        pullRequests={[]}
        openLink={vi.fn()}
        onClose={noop}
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

it("offers the project field when no project is known", () => {
  const html = renderToStaticMarkup(
    <CreateCampaignDialog
      projects={[]}
      initialProject={undefined}
      defaults={{ autonomy: "pull_request", dailyMinutes: null }}
      onCreate={vi.fn()}
      onClose={noop}
    />,
  );
  expect(html).toContain("Select Project");
  expect(html).toContain("What do you want to do?");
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
    expect(html).toContain("33%");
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

  it("lists all open tasks first and finished tasks after inside the scrollable card body", () => {
    const open = Array.from({ length: 7 }, (_, at) => `open-${at}`);
    const html = home({
      tasks: [task("finished", { status: "done" }), ...open.map((id) => task(id))],
    });
    expect(html).toContain("open-6");
    expect(html).toContain("finished");
    expect(html.indexOf("open-6")).toBeLessThan(html.indexOf("finished"));
    expect(html).not.toContain("Show All");
    expect(html).not.toContain("Show Fewer");
    expect(html).toContain("campaign-home-card-body");
    expect(home({ tasks: [] })).toContain("No tasks yet");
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
    expect(html).toContain('aria-label="Working agents / active agents: 0/1"');
    expect(html).toContain(">0/1<");
    expect(html).toContain('aria-label="Orders home"');
    expect(html).not.toContain("campaign-home-repository");
  });

  it("points at who waits on the person, and at a used-up day", () => {
    const trackerHandle = generateAssistantHandle([], () => 0);
    const ownerHandle = { name: "calm-crane", animal: "crane", color: "green" } as const;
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
        { id: "owner", label: "Work Owner", state: "waiting" as const, handle: ownerHandle },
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
    // Needs You and Agents share the same Work Owner handle.
    expect(rowsFor("Work Owner")).toHaveLength(2);
    for (const row of rowsFor("Work Owner")) {
      expect(row).toContain('class="campaign-row-icon"');
      expect(row).toContain('<img class="campaign-row-icon"');
      expect(row).toContain('data-tooltip="calm-crane"');
      expect(row).not.toContain(campaignIconUrl);
    }
    expect(rowsFor("Writer")[0]).toContain('class="campaign-row-icon"');
    expect(rowsFor("Writer")[0]).toContain('data-tooltip="humble-dragonfly"');
    expect(rowsFor("Tracker")[0]).toContain('class="campaign-row-icon"');
    expect(rowsFor("Tracker")[0]).toContain(`data-tooltip="${trackerHandle.name}"`);
    expect(html).toContain('aria-label="Working agents / active agents: 1/2"');
    expect(html).toContain(">1/2<");
  });
});

describe("inherited activity in a campaign's accordion", () => {
  const owner = {
    id: "chat-1",
    run: { id: "owner-1", status: "idle", pending: [] },
    campaign: { id: "one" },
    workers: ["run-a"],
  } as unknown as OrchestrationChat;
  const tracker = {
    id: "Tracker",
    name: "Tracker",
    revision: 1,
    archived: false,
    campaign: "one",
  } as CustomAgentSummary;
  const trackerChat = (status: string) =>
    ({
      kind: "relay",
      customAgentId: "Tracker",
      conversationId: "conv-t",
      run: { id: "tracker-run", status, pending: [] },
    }) as unknown as OrchestrationChat;
  const worker = (status: string) =>
    ({
      record: { id: "run-a", status },
      view: { id: "run-a", status, pending: [] },
      label: "Writer",
    }) as unknown as DesktopRun;
  const made = (workerStatus: string, trackerStatus = "idle") => {
    const [view] = campaignViews(
      [
        summary("one", {
          tasks: [task("t", { status: "in_progress", agents: [{ id: "run-a", label: "Writer" }] })],
        }),
      ],
      [owner, trackerChat(trackerStatus)],
      [worker(workerStatus)],
      [tracker],
    );
    if (!view) throw new Error("no view");
    return view;
  };
  const card = (view: CampaignView, props: Partial<Parameters<typeof CampaignCard>[0]> = {}) =>
    renderToStaticMarkup(
      <CampaignCard
        {...handlers}
        view={view}
        selected={undefined}
        disabled={false}
        open
        onToggle={noop}
        rowOpen={() => false}
        onRow={noop}
        {...props}
      />,
    );
  const name = (html: string, label: string) =>
    new RegExp(`<span class="campaign-row-name"([^>]*)>${label}<`).exec(html)?.[1] ?? "none";
  const heading = (html: string, label: string) =>
    new RegExp(
      `<button type="button" class="campaign-section-toggle cds--accordion__heading"([^>]*)>(?:(?!</button>).)*<span id="[^"]*" class="campaign-section-label cds--accordion__title"([^>]*)>${label}<`,
    ).exec(html) ?? [];
  const title = (html: string) => html.slice(0, html.indexOf("campaign-toggle"));

  it("shows on a closed campaign's title, in words too, and not on an open one's", () => {
    const closed = title(card(made("running"), { open: false }));
    expect(name(closed, "one")).toBe(' data-spotlight="inherited"');
    expect(closed).toContain(
      'aria-label="one, Open Campaign Home" aria-description="An agent inside is working"',
    );
    expect(closed).toContain('title="Open Campaign Home\nAn agent inside is working"');
    // Opened, the title stops and the rows inside show it.
    const open = card(made("running"));
    expect(name(open, "one")).toBe("");
    expect(title(open)).toContain('aria-label="one, Open Campaign Home"');
    expect(title(open)).not.toContain("aria-description");
    expect(title(open)).toContain('title="Open Campaign Home"');
    expect(open).toContain("data-spotlight");
    // Its last worker stops: a closed title stops too.
    const done = title(card(made("finished"), { open: false }));
    expect(name(done, "one")).toBe("");
    expect(done).not.toContain("An agent inside is working");
  });

  it("omits the Work Owner's subagents from the open sidebar card", () => {
    const open = card(made("running"));
    expect(name(open, "Writer")).toBe("none");
    expect(name(open, "one")).toBe("");
  });

  it("shows the Work Owner's own turn on Main Chat or the folded header, and says it in words", () => {
    const working = {
      ...owner,
      run: { id: "owner-1", status: "running", pending: [] },
    } as unknown as OrchestrationChat;
    const [view] = campaignViews([summary("one")], [working], []);
    for (const open of [true, false]) {
      const html = card(view as CampaignView, { open });
      expect(name(html, open ? "Main Chat" : "one")).toBe(' data-spotlight="own"');
      expect(html).toContain('aria-description="Campaign Manager working"');
      if (open) expect(name(html, "one")).toBe("");
      else expect(html).toContain('title="Open Campaign Home\nCampaign Manager working"');
    }
    const chatFolded = card(view as CampaignView, {
      sectionOpen: (section) => section !== "chat",
      unread: { "owner-1": 1 },
    });
    expect(heading(chatFolded, "Chat")[2]).toBe(' data-spotlight="inherited"');
    expect(heading(chatFolded, "Chat")[1]).toContain(
      'aria-description="An agent inside is working, Unread"',
    );
    expect(chatFolded.match(/class="campaign-unread"/g)).toHaveLength(1);
    // Open with only an assistant at work: the header is still, the assistant shows it.
    const assistantOnly = card(made("idle", "running"));
    expect(name(title(assistantOnly), "one")).toBe("");
    expect(title(assistantOnly)).not.toContain("aria-description");
    // Closed with only an assistant at work: the header inherits it.
    const folded = title(card(made("idle", "running"), { open: false }));
    expect(name(folded, "one")).toBe(' data-spotlight="inherited"');
    expect(folded).toContain('aria-description="An agent inside is working"');
  });

  it("shows on a folded section's heading, in words too, and not on the campaign around it", () => {
    const folded = card(made("idle", "running"), {
      sectionOpen: (section) => section !== "assistants",
    });
    const [, toggle = "", label = ""] = heading(folded, "Assistants");
    expect(label).toBe(' data-spotlight="inherited"');
    expect(toggle).toContain('aria-description="An agent inside is working"');
    expect(toggle).toContain('data-tooltip="An agent inside is working"');
    expect(name(folded, "one")).toBe("");
    expect(folded).not.toContain(">Tracker<");
    // Open, the heading stops and the assistant's own row shows it.
    const open = card(made("idle", "running"));
    const [, openToggle = "", openLabel = ""] = heading(open, "Assistants");
    expect(openLabel).toBe("");
    expect(openToggle).not.toContain("aria-description");
    expect(name(open, "Tracker")).toBe(' data-spotlight="own"');
    // A folded Tasks section shows the work of an agent on one of its tasks.
    const tasks = card(made("running"), { sectionOpen: (section) => section !== "tasks" });
    expect(heading(tasks, "Tasks")[2]).toBe(' data-spotlight="inherited"');
    expect(heading(card(made("finished"), { sectionOpen: () => false }), "Tasks")[2]).toBe("");
  });

  it("hides a working row on show in a folded section, and its heading takes the work", () => {
    const selected = { kind: "task", campaignId: "one", taskId: "t" } as const;
    const html = card(made("running"), { sectionOpen: (section) => section !== "tasks", selected });
    expect(name(html, "t")).toBe("none");
    expect(heading(html, "Tasks")[2]).toBe(' data-spotlight="inherited"');
    // Opened, the row is back with its own spotlight and the heading is still.
    const open = card(made("running"), { selected });
    expect(name(open, "t")).toBe(' data-spotlight="own"');
    expect(heading(open, "Tasks")[2]).toBe("");
  });
});

describe("the Work Owner's activity spinner", () => {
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
  /** The header summarizes activity while folded. */
  const ownerRow = (made: CampaignView, open = true) => {
    const html = renderToStaticMarkup(
      <CampaignCard
        {...handlers}
        view={made}
        selected={undefined}
        disabled={false}
        open={open}
        onToggle={noop}
        rowOpen={() => false}
        onRow={noop}
      />,
    );
    return html.slice(0, html.indexOf("campaign-toggle"));
  };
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

  it("shows while idle with agents at work only on a closed header", () => {
    const closed = ownerRow(view("idle", "running", "queued"), false);
    expect(closed).toContain('<span class="campaign-row-name" data-spotlight="inherited">');
    expect(closed).toContain('aria-description="An agent inside is working"');
    expect(closed).not.toContain("agent-working-slot");
    // Open, its subagents are listed and show their own work.
    expect(ownerRow(view("idle", "running", "queued"))).not.toContain("data-spotlight");
  });

  it("is hidden once its agents end", () => {
    const row = ownerRow(view("idle", "finished", "cancelled"), false);
    expect(row).not.toContain("data-spotlight");
    expect(row).not.toContain("aria-description");
    expect(row).toContain('aria-label="one, Open Campaign Home"');
  });

  it("says Campaign Manager working while its own turn runs", () => {
    const row = ownerRow(view("running", "running", "finished"), false);
    expect(row).toContain('<span class="campaign-row-name" data-spotlight="own">');
    expect(row).toContain('aria-description="Campaign Manager working"');
  });

  it("on Home, shows its own turn on its name and says what it waits on in words on its button", () => {
    // Home lists every agent, so one that only waits on others shows no spotlight: theirs do.
    const waiting = homeRow(view("idle", "running", "finished"));
    expect(waiting).not.toContain("agent-working-slot");
    expect(waiting).not.toContain("data-spotlight");
    expect(waiting).toContain('aria-description="Monitoring 1 agent"');
    expect(waiting).toContain('data-tooltip="Monitoring 1 agent"');
    // The words are on the row's button, which the keyboard already reaches: no stop of its own.
    expect(waiting).not.toContain("tabindex");
    expect(waiting).not.toContain('role="img"');
    const idle = homeRow(view("idle", "finished", "finished"));
    expect(idle).not.toContain("data-spotlight");
    expect(idle).not.toContain("aria-description");
    expect(idle).toContain('<span class="campaign-home-name">Work Owner</span>');
    // Its own turn: the spotlight on its name; the detail beside it already says Working.
    const working = homeRow(view("running", "running", "finished"));
    expect(working).toContain(
      '<span class="campaign-home-name" data-spotlight="own">Work Owner</span>',
    );
    expect(working).toContain(">Working<");
    expect(working).not.toContain("aria-description");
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
      cardTab(made, "Assistants")
        .split("<button")
        .find((each) => each.includes(">Reviewer<")) ?? "";
    expect(row).toContain('<span class="campaign-row-name" data-spotlight="inherited">');
    expect(row).toContain('data-tooltip="Monitoring 1 agent"');
  });
});

describe("the campaign of a subagent's chat, as Code60's host decides it", () => {
  const view = (id: string, assistants: string[] = [], linked: string[] = []) => ({
    summary: {
      id,
      tasks: [{ task: { agents: linked.map((agent) => ({ id: agent })) } }],
    } as unknown as CampaignSummary,
    assistants: assistants.map((assistant) => ({ agent: { id: assistant } })) as never,
  });
  const views = [view("w"), view("x", ["bugs"]), view("y", [], ["linked", "plain"])];
  const of = (chats: object[], id: string | undefined) =>
    workerCampaign(views, chats as never, id)?.summary.id;

  it("is the campaign of the chat that lists it, else of the chat that keeps it as retired", () => {
    const chats = [
      { campaign: { id: "w" }, workers: ["live"], retiredWorkers: ["a"] },
      { customAgentId: "bugs", workers: ["helper"], retiredWorkers: ["b"] },
    ];
    expect(of(chats, "live")).toBe("w");
    expect(of(chats, "helper")).toBe("x");
    expect(of(chats, "a")).toBe("w");
    expect(of(chats, "b")).toBe("x");
    expect(of(chats, undefined)).toBeUndefined();
  });

  it("takes the chat that lists it now before any chat that retired it, then the first such chat", () => {
    // Two chats keep the same id as retired: the first in Code60's order decides.
    const twice = [
      { campaign: { id: "x" }, retiredWorkers: ["a"] },
      { campaign: { id: "w" }, retiredWorkers: ["a"] },
    ];
    expect(of(twice, "a")).toBe("x");
    expect(of([...twice].reverse(), "a")).toBe("w");
    // A chat that lists it as its worker now comes before an earlier chat that retired it.
    const live = [
      { campaign: { id: "x" }, retiredWorkers: ["a"] },
      { campaign: { id: "w" }, workers: ["a"] },
    ];
    expect(of(live, "a")).toBe("w");
  });

  it("is none when a chat of no campaign knows it, whatever task links it", () => {
    expect(of([{ workers: ["plain"] }], "plain")).toBeUndefined();
    expect(of([{ retiredWorkers: ["plain"] }], "plain")).toBeUndefined();
    expect(of([{ customAgentId: "outside", workers: ["plain"] }], "plain")).toBeUndefined();
    // Only a subagent no chat knows is placed by the task it was dispatched for.
    expect(of([{ workers: ["other"] }], "linked")).toBe("y");
    expect(of([], "unknown")).toBeUndefined();
  });
});
