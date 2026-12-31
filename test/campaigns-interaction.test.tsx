import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApplicationClient,
  CampaignFile,
  CampaignPull,
  CampaignSummary,
  CampaignTask,
} from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  // The campaign and its mounted task editor have independent lifetimes.
  const hooks = Object.fromEntries(
    Object.keys(runtime.current.hooks).map((name) => [
      name,
      (...args: unknown[]) => {
        const current = harness().hooks as unknown as Record<
          string,
          (...args: unknown[]) => unknown
        >;
        return current[name]?.(...args);
      },
    ]),
  );
  return { ...actual, ...hooks };
});

import type { CampaignHomeAgentTarget } from "../src/renderer/campaigns/campaign-agent-chat-modal.js";
import {
  AssistantHeader,
  GoalFields,
  SideChatHeader,
} from "../src/renderer/campaigns/campaign-assistant.js";
import { CampaignBrief } from "../src/renderer/campaigns/campaign-brief.js";
import { CampaignCard } from "../src/renderer/campaigns/campaign-card.js";
import { CampaignConfirmations } from "../src/renderer/campaigns/campaign-confirmations.js";
import { CampaignHeader } from "../src/renderer/campaigns/campaign-header.js";
import { CampaignHome } from "../src/renderer/campaigns/campaign-home.js";
import { LimitFields } from "../src/renderer/campaigns/campaign-limits.js";
import { CampaignList } from "../src/renderer/campaigns/campaign-list.js";
import { campaignViews } from "../src/renderer/campaigns/campaign-model.js";
import { PullView, TaskView, WorkspaceFileView } from "../src/renderer/campaigns/campaign-panel.js";
import { CampaignQuestions, QuestionCard } from "../src/renderer/campaigns/campaign-questions.js";
import { Reveal } from "../src/renderer/campaigns/campaign-reveal.js";
import { CampaignRulesCard, RuleProposalCard } from "../src/renderer/campaigns/campaign-rules.js";
import {
  CampaignSettings,
  type CampaignSettingsActions,
} from "../src/renderer/campaigns/campaign-settings.js";
import { CreateCampaignDialog } from "../src/renderer/campaigns/create-campaign.js";
import { useCampaignViews } from "../src/renderer/campaigns/use-campaign-views.js";
import type { AssistantManager } from "../src/renderer/chat-history-assistants.js";
import { type MainTabs, updateMainTabs } from "../src/renderer/chat-tabs.js";
import { conversationId, shownChatKey } from "../src/renderer/chats.js";
import { ContentPageHeader } from "../src/renderer/content-page-header.js";
import { useConversationOpens } from "../src/renderer/conversation-opens.js";
import { AgentEditor } from "../src/renderer/custom-agents.js";
import { type DecisionItem, DecisionStack } from "../src/renderer/decision-stack.js";
import {
  type NavigationActions,
  useNavigationActions,
} from "../src/renderer/navigation-actions.js";
import { NavigationRecorder } from "../src/renderer/navigation-history.js";
import { useProjectWorkspace } from "../src/renderer/project-workspace.js";
import { type ShownSnapshot, type ShownState, shownView } from "../src/renderer/shown-view.js";
import { initialTabs, updateTabs } from "../src/renderer/tabs.js";
import { workAreaActions } from "../src/renderer/work-area-tabs.js";
import { createHookHarness, elements } from "./support/hook-harness.js";

type Node = ReturnType<typeof elements>[number];
type Fn = (...args: unknown[]) => unknown;
const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
/**
 * Elements with those a component takes in other props: a dialog's footer, and the cards of the
 * one list of what waits for the person.
 */
const all = (node: unknown): Node[] =>
  elements(node).flatMap((each) => [
    each,
    ...all(each.props.footer),
    ...(each.type === DecisionStack
      ? all((each.props.items as DecisionItem[]).map((item) => item.node))
      : []),
  ]);
/** What waits for the person in the list, in the order given to it. */
const waitingItems = (node: unknown) =>
  all(node).flatMap((each) =>
    each.type === DecisionStack ? (each.props.items as DecisionItem[]) : [],
  );
const words = (node: unknown): string =>
  Array.isArray(node)
    ? node.map(words).join("")
    : typeof node === "string"
      ? node
      : node && typeof node === "object" && "props" in node
        ? words((node as Node).props.children)
        : "";
const button = (node: unknown, label: string) => {
  const found = all(node).find(
    (each) =>
      ("onClick" in each.props || each.props.type === "submit") &&
      (words(each) === label || each.props.label === label),
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
};
const field = (node: unknown, label: string) => {
  const found = all(node).find(
    (each) => each.props.labelText === label || each.props["aria-label"] === label,
  );
  if (!found) throw new Error(`No field ${label}`);
  return found;
};
const call = (node: Node, prop: string, ...args: unknown[]) => (node.props[prop] as Fn)(...args);
const click = (node: unknown, label: string) => call(button(node, label), "onClick");
const type = (node: unknown, label: string, value: string) =>
  call(field(node, label), "onChange", { target: { value } });
const notices = (node: unknown) =>
  all(node)
    .filter((each) => typeof each.props.message === "string")
    .map((each) => each.props.message);
/** Runs one of a heading's actions. */
const action = (node: unknown, id: string) => {
  const actions = all(node).find((each) => Array.isArray(each.props.actions))?.props.actions;
  (actions as { id: string; run(): void }[]).find((each) => each.id === id)?.run();
};
const submit = (node: unknown) => {
  const form = all(node).find((each) => each.type === "form");
  if (!form) throw new Error("No form");
  call(form, "onSubmit", { preventDefault() {} });
};

/** Renders until its effects and promises have settled. */
async function shown<T>(component: () => T): Promise<T> {
  harness().render(component);
  await settle();
  harness().render(component);
  await settle();
  return harness().render(component);
}

const task = (digest: string, title = "Write"): CampaignTask => ({
  digest,
  modified: "",
  task: { format: 1, id: "t", title, status: "open", steps: [{ text: "One" }] },
});
const file = (text: string, digest = "d1") => ({ path: "a.md", text, digest }) as CampaignFile;
const keeper = () => {
  let value: unknown;
  return {
    get: () => value,
    set: (next: unknown) => {
      value = next;
    },
  };
};

const LIMITS = { autonomy: "pull_request" as const, dailyMinutes: null };

beforeEach(() => {
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("creating a campaign", () => {
  it("tries again with the same id, so a lost reply never makes a second one", async () => {
    const onCreate = vi.fn().mockRejectedValueOnce(new Error("Lost")).mockResolvedValue(undefined);
    const onClose = vi.fn();
    const view = () =>
      shown(() =>
        CreateCampaignDialog({
          projects: [{ id: "p", path: "/shop" }],
          initialProject: "p",
          defaults: LIMITS,
          onCreate,
          onClose,
        }),
      );
    submit(await view());
    expect(onCreate).not.toHaveBeenCalled();
    type(await view(), "What do you want to do?", " Export orders ");
    submit(await view());
    const failed = await view();
    expect(notices(failed)).toEqual(["Lost."]);
    expect(onClose).not.toHaveBeenCalled();
    submit(failed);
    await view();
    expect(onClose).toHaveBeenCalledOnce();
    const [first, second] = onCreate.mock.calls;
    expect(second).toEqual(first);
    expect(first?.slice(1)).toEqual(["p", "Export orders", LIMITS]);
  });
});

describe("Campaign Settings", () => {
  const view =
    (onRename: Fn, onArchive: Fn, onClose = vi.fn()) =>
    () =>
      shown(() =>
        CampaignSettings({
          title: "Orders",
          limits: LIMITS,
          onRename: onRename as never,
          onLimits: vi.fn(),
          onArchive: onArchive as never,
          onClose,
        }),
      );

  it("keeps the name and reason on failure and retries with Enter", async () => {
    const rename = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(undefined);
    const close = vi.fn();
    const show = view(rename, vi.fn(), close);
    type(await show(), "Name", "   ");
    expect(button(await show(), "Save").props.disabled).toBe(true);
    type(await show(), "Name", " Export ");
    click(await show(), "Save");
    const failed = await show();
    expect(notices(failed)).toEqual(["Offline."]);
    expect(close).not.toHaveBeenCalled();
    call(field(failed, "Name"), "onKeyDown", { key: "Enter", nativeEvent: { isComposing: false } });
    await show();
    expect(rename).toHaveBeenLastCalledWith("Export");
    expect(close).toHaveBeenCalledOnce();
  });

  it("saves only edited settings when the Work Owner names a campaign during editing", async () => {
    const onRename = vi.fn();
    const onLimits = vi.fn();
    const show = (title: string) =>
      shown(() =>
        CampaignSettings({
          title,
          limits: { ...LIMITS, dailyMinutes: 65 },
          onRename,
          onLimits,
          onArchive: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    const fields = all(await show("Initial")).find((each) => each.type === LimitFields) as Node;
    call(fields, "onChange", { autonomy: "report", hours: "1.1" });
    const updated = await show("Orders");
    expect(field(updated, "Name").props.value).toBe("Orders");
    click(updated, "Save");
    await settle();
    expect(onRename).not.toHaveBeenCalled();
    expect(onLimits).toHaveBeenCalledWith({ autonomy: "report", dailyMinutes: 65 }, false);
  });

  it("keeps the Work Owner chat focused on the conversation and its brief", async () => {
    const onCatchUp = vi.fn();
    const handle = { name: "calm-crane", animal: "crane", color: "green" } as const;
    const render = (briefing: boolean) =>
      CampaignHeader({ ownerKey: "w", briefing, onCatchUp, handle });
    const heading = all(render(false)).find((each) => each.type === ContentPageHeader);
    expect(heading?.props).toMatchObject({
      title: "Work Owner",
      titleIcon: { props: { handle, owner: true } },
    });
    expect(heading?.props).not.toHaveProperty("actions");
    click(heading?.props.actionBarItems, "Catch Me Up");
    expect(onCatchUp).toHaveBeenCalledOnce();
    const busy = all(render(true)).find((each) => each.type === ContentPageHeader);
    expect(button(busy?.props.actionBarItems, "Catch Me Up").props.disabled).toBe(true);
  });

  it("names the saved campaign when confirming archive and preserves edits on cancel", async () => {
    const archive = vi.fn().mockResolvedValue(undefined);
    const show = view(vi.fn(), archive);
    type(await show(), "Name", "Draft");
    click(await show(), "Archive campaign");
    const dialog = await show();
    expect(dialog.props.title).toBe("Archive Orders?");
    expect(archive).not.toHaveBeenCalled();
    click(dialog, "Cancel");
    expect(field(await show(), "Name").props.value).toBe("Draft");
    click(await show(), "Archive campaign");
    click(await show(), "Archive");
    await show();
    expect(archive).toHaveBeenCalledOnce();
  });
});

describe("a question", () => {
  const card = (onAnswer: Fn, digest = "d1", readFile: Fn = async () => file("# Spec")) => {
    const list = CampaignQuestions({
      questions: [{ id: "q", question: "Right?", path: "a.md", digest, askedAt: "" }],
      readFile: readFile as never,
      openLink: vi.fn(),
      onOpenFile: vi.fn(),
      onAnswer: onAnswer as never,
    });
    const element = elements(list).find((each) => "question" in each.props) as Node;
    return () => shown(() => (element.type as Fn)(element.props));
  };

  it("needs words for a change, and none to approve", async () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    const show = card(answer);
    click(await show(), "Request Changes");
    expect(button(await show(), "Send").props.disabled).toBe(true);
    type(await show(), "What should change?", " Add totals ");
    click(await show(), "Send");
    expect(answer).toHaveBeenLastCalledWith(expect.anything(), "change", "Add totals");
  });

  it("goes back from a disagreement, and says why an answer failed", async () => {
    const answer = vi.fn().mockRejectedValue(new Error("Already answered"));
    const show = card(answer);
    click(await show(), "Disagree");
    expect(button(await show(), "Send").props.disabled).toBe(false);
    click(await show(), "Back");
    click(await show(), "Approve");
    const failed = await show();
    expect(notices(failed)).toEqual(["Already answered."]);
    expect(button(failed, "Approve").props.disabled).toBe(false);
  });

  it("does not show another version as the one to approve", async () => {
    const view = await card(vi.fn(), "older")();
    expect(notices(view)[0]).toContain("changed after it was shown");
    expect(all(view).some((each) => each.props.text === "# Spec")).toBe(false);
  });

  it("says when its file cannot be read", async () => {
    const view = await card(vi.fn(), "d1", async () => Promise.reject(new Error("Gone")))();
    expect(notices(view)).toEqual(["Gone."]);
  });
});

describe("campaign pull request details", () => {
  const pull: CampaignPull = {
    number: 412,
    title: "Export orders",
    repository: "acme/shop",
    branch: "code60/export",
    base: "main",
    head: "0123456789abcdef0123456789abcdef01234567",
    state: "open",
    updatedAt: "2026-12-29T12:00:00Z",
    review: "earlier",
    openedOutside: false,
    mergedOutside: false,
  };
  const draw = (change: Partial<CampaignPull>) =>
    renderToStaticMarkup(<PullView pull={{ ...pull, ...change }} openLink={vi.fn()} />);

  it("keeps running checks visible alongside failures and identifies a stale review", () => {
    const html = draw({ checks: { state: "failure", total: 26, failed: 2, pending: 1 } });
    for (const text of ["Open", "23 passed", "2 failed", "1 running", "Reviewed an earlier commit"])
      expect(html).toContain(text);
    expect(html).not.toContain("Merged without");
    expect(html).toContain(pull.branch);
    expect(html).toContain("main");
    expect(html).toContain("0123456");
    expect(html).toContain(pull.updatedAt);
  });

  it("distinguishes unknown and empty checks and never draws an empty bar", () => {
    const queued = draw({ state: "queued", review: "approved" });
    expect(queued).toContain("In merge queue");
    expect(queued).toContain("Approved");
    expect(queued).toContain("Not reported");
    const closed = draw({
      state: "closed",
      review: "changes",
      checks: { state: "none", total: 0, failed: 0, pending: 0 },
    });
    expect(closed).toContain("Closed");
    expect(closed).toContain("Changes requested");
    expect(closed).toContain("No checks");
    for (const html of [queued, closed]) expect(html).not.toContain("campaign-check-bar");
  });

  it("uses the actual merge date and warns if only an earlier commit was reviewed", () => {
    const mergedAt = "2026-12-28T10:05:00Z";
    const html = draw({ state: "merged", mergedAt, openedOutside: true, mergedOutside: true });
    expect(html).toContain(mergedAt);
    expect(html).not.toContain(pull.updatedAt);
    expect(html).toContain("Merged without an independent review of this commit.");
    expect(html).toContain("Opened and merged outside Code60");
    expect(draw({ state: "merged", review: "approved" })).not.toContain("Merged without");
  });

  it("opens only the selected repository and PR through the application's link handler", () => {
    const openLink = vi.fn().mockResolvedValue(true);
    const view = PullView({ pull, openLink });
    expect(openLink).not.toHaveBeenCalled();
    click(view, "Open on GitHub");
    expect(openLink).toHaveBeenCalledExactlyOnceWith({
      url: "https://github.com/acme/shop/pull/412",
    });
  });
});

describe("a task in the work area", () => {
  const panel = (props: Partial<Parameters<typeof TaskView>[0]>) =>
    shown(() =>
      TaskView({
        saved: task("1"),
        agents: [],
        kept: keeper(),
        onSave: vi.fn(),
        onAgent: vi.fn(),
        onFile: vi.fn(),
        onPull: vi.fn(),
        ...props,
      }),
    );

  it("A9 keeps a new draft's identity across remounts until the next edit", async () => {
    const kept = keeper();
    const show = () => panel({ kept, saved: undefined });
    type(await show(), "Title", "Submitted");
    await show();
    const submitted = kept.get();
    expect(submitted).toBeDefined();
    harness().unmount();
    const reopened = await show();
    expect(kept.get()).toBe(submitted);
    type(reopened, "Title", "Newer");
    await show();
    expect(kept.get()).not.toBe(submitted);
  });

  it("edits steps and saves against the version it was made from", async () => {
    const kept = keeper();
    const onSave = vi.fn().mockResolvedValue(task("2", "Write it"));
    const show = () => panel({ kept, onSave });
    type(await show(), "Title", "Write it");
    call(field(await show(), "Step 1 done"), "onChange", { target: { checked: true } });
    click(await show(), "Add step");
    type(await show(), "Step 2", "Two");
    type(await show(), "Status", "done");
    submit(await show());
    expect(onSave).toHaveBeenCalledWith(
      {
        title: "Write it",
        status: "done",
        steps: [{ text: "One", done: true }, { text: "Two" }],
      },
      task("1"),
    );
    await settle();
    expect(kept.get()).toBeDefined();
  });

  it("follows the saved task until the person types, then never overwrites a newer one", async () => {
    const kept = keeper();
    const onSave = vi.fn();
    await panel({ kept });
    const followed = await panel({ kept, saved: task("2", "Renamed") });
    expect(field(followed, "Title").props.value).toBe("Renamed");
    type(followed, "Notes", "Mine");
    const stale = await panel({ kept, onSave, saved: task("3", "Again") });
    expect(notices(stale)).toEqual(["This task changed while you were editing it."]);
    const notice = all(stale).find((each) => each.props.action)?.props.action;
    (notice as { onClick(): void }).onClick();
    const current = await panel({ kept, saved: task("3", "Again") });
    expect(field(current, "Title").props.value).toBe("Again");
    expect(kept.get()).toBeUndefined();
  });

  it("keeps the edit when saving fails, and drops it on Discard Changes", async () => {
    const kept = keeper();
    const onSave = vi.fn().mockRejectedValue(new Error("Disk full"));
    const show = () => panel({ kept, onSave });
    click(await show(), "Delete");
    submit(await show());
    const failed = await show();
    expect(notices(failed)).toEqual(["Disk full."]);
    expect(kept.get()).toBeDefined();
    click(failed, "Discard Changes");
    expect(field(await show(), "Step 1").props.value).toBe("One");
  });
});

describe("a file in the work area", () => {
  it("saves against the version it was opened at and keeps the text when that fails", async () => {
    const kept = keeper();
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new Error("The file changed"))
      .mockResolvedValue(file("New", "d2"));
    const show = () =>
      shown(() =>
        WorkspaceFileView({
          path: "a.md",
          version: 1,
          kept,
          readFile: async () => file("Old"),
          onSave,
          openLink: vi.fn(),
        }),
      );
    click(await show(), "Edit");
    type(await show(), "a.md", "New");
    click(await show(), "Save");
    const failed = await show();
    expect(notices(failed)).toEqual(["The file changed."]);
    expect(kept.get()).toEqual({ file: file("Old"), draft: "New" });
    click(failed, "Save");
    await show();
    expect(onSave).toHaveBeenLastCalledWith("a.md", "New", "d1");
    expect(kept.get()).toBeUndefined();
  });
});

const summary = (change: Partial<CampaignSummary> = {}) =>
  ({
    id: "w",
    projectId: "stored",
    title: "Orders",
    archived: false,
    tasks: [task("1")],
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

/** The page's campaign parts over a fake client. */
function page(
  list: CampaignSummary[],
  options: {
    shownOwner?: boolean;
    loaded?: boolean;
    assistants?: AssistantManager;
    chat?: object;
    customAgents?: object[];
    /** The Work Owner's subagents, and the one whose chat is on show. */
    runs?: object[];
    workerId?: string;
    /** Subagents the Work Owner's chat keeps only as retired, after a restart or a rewind. */
    retired?: string[];
    /** Chats beside the Work Owner's that Code60 lists. */
    chats?: object[];
    /** The client's Custom Assistant requests. */
    customAgent?: ApplicationClient["customAgent"];
    /** Routes Campaign Home agent clicks to the single-agent chat modal. */
    onHomeAgent?: (target: CampaignHomeAgentTarget) => void;
  } = {},
) {
  const owner = {
    id: "chat",
    kind: "project",
    run: { id: "owner", status: "idle", pending: [] },
    campaign: { id: "w" },
    workers: (options.runs ?? [])
      .map((run) => (run as { record: { id: string } }).record.id)
      .filter((id) => !options.retired?.includes(id)),
    ...(options.retired ? { retiredWorkers: options.retired } : {}),
  };
  const pluginCall = vi.fn(async (_plugin: string, method: string, _input: unknown) => {
    if (method === "listAll") return structuredClone(list) as unknown;
    if (method === "defaults") return { autonomy: "merge", dailyMinutes: 60 };
    if (method === "confirm") return { message: "Confirmed: Merge pull request 412" };
    if (method === "answer") return { message: "Approved: a.md" };
    if (method === "saveTask") return task("2");
    if (method === "saveRule" || method === "answerRule") return list[0];
    return {};
  });
  const chatAction = vi.fn(async (request: { type: string }) =>
    request.type === "new" ? { type: "chat-opened", id: "chat" } : undefined,
  );
  const openProject = vi.fn(async () => "loaded-now");
  // As in the app: every conversation that is shown is counted, whoever opened it, and the
  // count is what tells Campaign Home to step aside.
  const app = {
    shown: true,
    blank: false,
    openedChat: undefined as string | undefined,
    workerId: options.workerId,
    opens: 0,
    chat: undefined as object | undefined,
    revision: 0,
  };
  const navigation = {
    pending: false,
    open: vi.fn(async (_target: unknown) => true),
    chatAction: vi.fn(async (_request: unknown) => undefined),
  };
  const counted = {
    checkpoint: () => () => true,
    get pending() {
      return navigation.pending;
    },
    open: async (target: unknown) => {
      const opened = await navigation.open(target);
      if (opened) {
        app.opens++;
        const { id } = target as { id: string };
        const chat = (base.chats as ShownSnapshot["chats"]).find(
          (each) => conversationId(each) === id,
        );
        app.openedChat = chat ? shownChatKey(chat) : undefined;
      }
      return opened;
    },
    chatAction: async (request: unknown) => {
      const done = await navigation.chatAction(request);
      app.opens++;
      return done;
    },
  };
  const notify = vi.fn();
  const loaded = options.loaded !== false;
  const base = {
    database: "/db",
    databaseEpoch: 3,
    projectId: "live",
    knownProjects: [
      { id: "stored", path: "/shop", ...(loaded ? { instanceId: "live", loaded: {} } : {}) },
    ],
    chats: [...(options.shownOwner === false ? [] : [owner]), ...(options.chats ?? [])],
    chat: options.chat ?? (options.shownOwner === false ? { id: "other" } : owner),
    customAgents: options.customAgents ?? [],
  };
  const githubProjects = vi.fn(async () => ({
    databaseEpoch: 3,
    projects: [{ repository: { owner: "acme", name: "shop" } }],
  }));
  const client = {
    pluginCall,
    orchestrationChatAction: chatAction,
    openProject,
    openWebLink: vi.fn(),
    githubProjects,
    ...(options.customAgent ? { customAgent: options.customAgent } : {}),
  } as unknown as ApplicationClient;
  const show = () =>
    shown(() =>
      useCampaignViews({
        api: client,
        snapshot: {
          ...base,
          ...(app.chat ? { chat: app.chat } : {}),
          pluginRevisions: { campaigns: app.revision },
        } as unknown as ShownSnapshot,
        runs: (options.runs ?? []) as never,
        workerId: app.workerId,
        navigation: counted as unknown as NavigationActions,
        conversationOpens: app.opens,
        shown: app.shown,
        openedChat: app.openedChat,
        blank: app.blank,
        showChats: () => {
          app.shown = true;
        },
        dismissBlank: () => {
          app.blank = false;
        },
        assistants: options.assistants,
        onHomeAgent: options.onHomeAgent,
        notify,
      }),
    );
  const calls = (method: string) =>
    pluginCall.mock.calls.filter(([, name]) => name === method).map(([, , input]) => input);
  return {
    ...{
      show,
      calls,
      pluginCall,
      chatAction,
      openProject,
      navigation,
      notify,
      githubProjects,
      client,
      base,
    },
    /** What the rest of the app does: its own navigation, and the conversation it shows. */
    app: {
      ...counted,
      state: app,
      show(chat: object | undefined, workerId?: string) {
        app.workerId = workerId;
        app.chat = chat;
      },
      /** The campaigns changed: Code60 tells the page to read them again. */
      changed() {
        app.revision++;
      },
      owner,
    },
  };
}
/** The view of the tab that fills the work area. */
const viewed = (parts: { documents: { view: unknown } | undefined }) =>
  parts.documents?.view as Node;
const cardList = (parts: { list(query: string): unknown }) => parts.list("") as Node;
const part = (parts: { header: unknown }, type: unknown) => {
  const found = all(parts.header).find((each) => each.type === type);
  if (!found) throw new Error("Not shown");
  return found;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const roles = ["Work Owner", "Side Chat"] as const;

function linkedCampaigns(role: (typeof roles)[number], extra = false) {
  const side = { kind: "relay", customAgentId: "s", conversationId: "side" };
  const other = {
    kind: "project",
    run: { id: "other", status: "idle", pending: [] },
    campaign: { id: "b" },
  };
  const owner =
    role === "Work Owner"
      ? { kind: "work_owner" as const }
      : { kind: "assistant" as const, id: "s" };
  const a = summary({ tasks: [] });
  const b = summary({ id: "b", title: "Second", tasks: [] });
  const ordinary = { kind: "project", run: { id: "plain" }, workers: [] as string[] };
  const third = { ...other, campaign: { id: "c" }, run: { ...other.run, id: "third" } };
  const c = summary({ id: "c", title: "Third", tasks: [] });
  const relay = { kind: "relay", conversationId: "relay" };
  const fixture = page(extra ? [a, b, c] : [a, b], {
    chat: other,
    chats: [side, other, ordinary, ...(extra ? [third, relay] : [])],
    customAgents: [{ id: "s", campaign: "w", kind: "side", name: "Crane" }],
    runs: [{ record: { id: "sub", agent: "codex", status: "running" } }],
  });
  const { app, show } = fixture;
  const target = role === "Work Owner" ? app.owner : side;
  const seed = (title: string): CampaignTask => ({
    digest: title,
    modified: "",
    task: {
      format: 1,
      id: title.toLowerCase(),
      title,
      status: "open",
      owner,
      agents: [{ id: "sub" }],
      files: [{ path: "notes.md" }],
    },
  });
  c.tasks = [seed("Third")];
  a.tasks = ["Alpha", "Beta", "Gamma", "Delta"].map(seed);
  b.tasks = ["Alpha", "Other"].map((title) => ({
    ...seed(title),
    task: { ...seed(title).task, owner: { kind: "work_owner" }, agents: [] },
  }));
  const visit = async (chat: object, workerId?: string) => {
    await app.open({
      kind: "conversation",
      id: workerId ?? (chat === side ? "side" : chat === other ? "other" : "owner"),
    });
    app.show(chat, workerId);
    return show();
  };
  const choose = async (taskId: string, campaignId = "w", home = false) => {
    const parts = await show();
    const from = home ? (parts.sidecarHome as { node: Node }).node : cardList(parts);
    call(from, "onItem", { kind: "task", campaignId, taskId });
    return show();
  };
  return { ...fixture, a, b, side, other, ordinary, owner, target, visit, choose };
}

type Parts = ReturnType<typeof useCampaignViews>;
function documentsOf(parts: Parts) {
  if (!parts.documents) throw new Error("Missing campaign documents");
  const { tabs, active } = parts.documents;
  if (active !== null) expect(tabs.some((tab) => tab.id === active)).toBe(true);
  return {
    labels: tabs.map(({ label }) => label),
    selected: tabs.find(({ id }) => id === active)?.label ?? null,
  };
}

/** Exercise the window's actual chat opens, history load, and worker selection across snapshots. */
function campaignWindow(role: (typeof roles)[number], crossProject = false) {
  const { client, base, target, a, b, chatAction, notify, openProject, pluginCall, calls } =
    linkedCampaigns(role, true);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  const api = { ...client, setVisibility: async () => {} } as ApplicationClient;
  const known = base.chats.map((entry) => ({
    ...entry,
    ...("kind" in entry && entry.kind === "project" ? { projectId: "live" } : {}),
  })) as ShownSnapshot["chats"];
  if (crossProject) {
    const remote = known.find((entry) => entry.campaign?.id === "c");
    if (!remote) throw new Error("Missing remote chat");
    Object.assign(remote, { projectId: "remote", workers: ["far"] });
  }
  const chat = known[base.chats.indexOf(target)];
  if (!chat) throw new Error("Missing starting chat");
  const state = {
    chat,
    fallback: false,
    listed: true,
    blank: false,
    loaded: true,
    tabs: initialTabs,
    revision: 0,
  };
  const selectChat = () => {
    state.tabs = updateTabs(state.tabs, { type: "select", id: "chat" });
  };
  const show = () =>
    shown(() => {
      const chats = state.fallback
        ? known.filter((entry) => entry.kind === "relay" && !entry.customAgentId)
        : state.loaded
          ? known
          : known.filter((entry) => entry.campaign?.id !== "b");
      const opens = useConversationOpens((key) => {
        const chat = known.find((entry) => shownChatKey(entry) === key);
        if (!chat) throw new Error("Unexpected destination");
        state.chat = chat;
      });
      const remote = state.chat.projectId === "remote";
      const worker = remote ? "far" : "sub";
      const snapshot = {
        ...base,
        pluginRevisions: { campaigns: state.revision },
        chats,
        chat: state.chat,
        projectId: remote ? "remote" : "live",
        directory: remote ? "/remote" : "/shop",
        polling: { sources: [] },
        knownProjects: [
          { id: "stored", instanceId: "live", path: "/shop", loaded: { workerIds: ["sub"] } },
          { id: "unloaded", path: "/second" },
          ...(crossProject
            ? [
                {
                  id: "far-project",
                  instanceId: "remote",
                  path: "/remote",
                  loaded: { workerIds: ["far"] },
                },
              ]
            : []),
        ],
        runs: state.listed ? [{ record: { id: worker, agent: "codex", status: "running" } }] : [],
        liveIds: state.listed ? [worker] : [],
      } as unknown as ShownSnapshot;
      if (state.fallback) {
        const view = shownView(
          { snapshot, events: {}, chatEventsByRun: {} } as unknown as Parameters<
            typeof shownView
          >[0],
          undefined,
        );
        if (!view) throw new Error("Missing fallback");
        snapshot.chat = view.snapshot.chat;
        expect(conversationId(snapshot.chat)).toBe("relay");
      }
      const { workerId, project, selectWorker } = useProjectWorkspace({
        api,
        state: { snapshot, events: {}, projectGeneration: 1 } as unknown as ShownState,
        tabs: state.tabs,
        splash: false,
        navigationPending: false,
        setTabs: vi.fn(),
        setBusy: vi.fn(),
        onWorkerSelection: vi.fn(),
        setError: vi.fn(),
        notify,
        onOpenConversation: opens.countOpen,
        onShowChat: opens.showChat,
      });
      const runs =
        crossProject && !remote
          ? [
              ...snapshot.runs,
              {
                record: { id: "far", agent: "codex", status: "running" },
              } as ShownSnapshot["runs"][number],
            ]
          : snapshot.runs;
      const navigation = useNavigationActions({
        api,
        tabs: state.tabs,
        database: base.database,
        databaseEpoch: base.databaseEpoch,
        projects: [],
        chats,
        runs,
        selectedId: workerId ?? conversationId(state.chat),
        onPage: (id) => {
          state.tabs = updateTabs(state.tabs, { type: "select", id });
        },
        onSection: vi.fn(),
        selectWorker,
        onArchived: vi.fn(),
        showChat: opens.showChat,
      });
      const parts = useCampaignViews({
        api,
        snapshot,
        runs,
        workerId,
        requestedWorkerId: project.requestedWorkerId,
        navigation,
        conversationOpens: opens.opens,
        openedChat: opens.openedChat,
        shown: state.tabs.active === "chat" && !state.tabs.empty,
        blank: state.blank,
        showChats: selectChat,
        dismissBlank: () => {
          state.blank = false;
        },
        assistants: undefined,
        notify,
      });
      return { ...parts, workerId, navigation };
    });
  const visit = async (id: string) => {
    expect(await (await show()).navigation.open({ kind: "conversation", id })).toBe(true);
    return show();
  };
  const pick = async (item: object) => {
    call(cardList(await show()), "onItem", item);
    return show();
  };
  const strip = async () => {
    const parts = await show();
    const id = conversationId(state.chat);
    if (!id) throw new Error("Missing chat");
    let tabs: MainTabs = { entries: [{ id, kind: "chat", kept: true }] };
    return workAreaActions({
      tabs,
      displayed: id,
      shown: id,
      extra: parts.documents,
      blank: {
        shown: state.blank,
        open: state.blank,
        set: ({ shown }) => {
          state.blank = shown;
        },
      },
      dispatch: (action) => {
        tabs = updateMainTabs(tabs, action);
      },
      open: (id) => parts.navigation.open({ kind: "conversation", id }),
      showPage: vi.fn(),
      showChats: selectChat,
      clear: () => {
        state.tabs = updateTabs(state.tabs, { type: "clear" });
      },
    });
  };
  return {
    show,
    visit,
    pick,
    strip,
    state,
    base,
    a,
    b,
    chatAction,
    openProject,
    pluginCall,
    calls,
  };
}

/** Mount the real editor returned by useCampaignViews and drive its submit and edit handlers. */
function taskEditor(show: () => Promise<Parts>) {
  const editor = createHookHarness();
  return {
    async render() {
      const view = viewed(await show());
      expect(view.type).toBe(TaskView);
      const parent = harness();
      runtime.current = editor;
      try {
        return await shown(() => TaskView(view.props as Parameters<typeof TaskView>[0]));
      } finally {
        runtime.current = parent;
      }
    },
    unmount: editor.unmount,
  };
}

describe.each(roles)("linked tasks for %s", (role) => {
  const source = role === "Work Owner" ? "owner" : "side";
  const alpha = { kind: "task", campaignId: "w", taskId: "alpha" };
  const otherTask = { kind: "task", campaignId: "b", taskId: "other" };
  const newTask = { kind: "new-task", campaignId: "w" };

  it.each(["initial", "explicit", "superseded", "success"])(
    "A6 cross-project worker history during Relay fallback, %s",
    async (phase) => {
      const { pick, show, visit, state, chatAction } = campaignWindow(role, true);
      if (phase !== "initial") await visit(source);
      await pick(alpha);
      const history = deferred<undefined>();
      chatAction.mockImplementationOnce(() => history.promise);
      const opening = (await show()).navigation.open({ kind: "conversation", id: "far" });
      expect(chatAction).toHaveBeenLastCalledWith({
        type: "open",
        projectId: "remote",
        id: "third",
      });
      state.fallback = true;
      const fallback = await show();
      expect(fallback.navigation.busy).toBe(true);
      expect(fallback.documents).toBeUndefined();
      if (phase === "superseded") {
        await fallback.navigation.open({ kind: "page", id: "settings" });
        await show();
      }
      if (phase === "success" || phase === "superseded") history.resolve(undefined);
      else history.reject(new Error("History unavailable"));
      expect(await opening).toBe(phase === "success");
      expect((await show()).navigation.busy).toBe(false);
      if (phase === "superseded") {
        expect(state.tabs.active).toBe("settings");
        await (await show()).navigation.open({ kind: "page", id: "chat" });
        await show();
      }
      state.fallback = false;
      const recovered = await show();
      if (phase === "success") {
        expect(recovered.workerId).toBe("far");
        expect(conversationId(state.chat)).toBe("third");
        expect(documentsOf(await visit(source)).labels).toEqual([]);
      } else {
        expect(recovered.workerId).toBeUndefined();
        expect(conversationId(state.chat)).toBe(source);
        expect(documentsOf(recovered)).toEqual({ labels: ["Alpha"], selected: "Alpha" });
        await visit("plain");
        expect(documentsOf(await visit(source)).labels).toEqual([]);
      }
    },
  );

  it.each(["underlying chat", "close New", "success"])(
    "A7 leaving New during delayed history via %s",
    async (choice) => {
      const { pick, strip, show, visit, state, chatAction } = campaignWindow(role);
      await pick(alpha);
      (await strip()).newTab();
      expect(documentsOf(await show())).toEqual({ labels: ["Alpha"], selected: null });
      const history = deferred<undefined>();
      chatAction.mockImplementationOnce(() => history.promise);
      expect((await pick(otherTask)).navigation.busy).toBe(true);
      await pick(otherTask);
      if (choice === "underlying chat") (await strip()).openTab(source);
      if (choice === "close New") (await strip()).closeBlank();
      await show();
      history.resolve(undefined);
      const result = await show();
      expect(result.navigation.busy).toBe(false);
      expect(state.blank).toBe(false);
      expect(chatAction).toHaveBeenCalledTimes(1);
      if (choice === "success") {
        expect(documentsOf(result)).toEqual({ labels: ["Other"], selected: "Other" });
        expect(documentsOf(await visit(source)).labels).toEqual([]);
      } else {
        expect(conversationId(state.chat)).toBe(source);
        expect(documentsOf(result)).toEqual({ labels: ["Alpha"], selected: null });
      }
      expect(documentsOf(await visit("other")).labels).toEqual([]);
    },
  );

  it.each(["save", "conflict"])(
    "A9 mounted published editor receives New notes before %s",
    async (phase) => {
      const { pick, show, pluginCall, calls, a, b } = campaignWindow(role);
      const editor = taskEditor(show);
      const create = deferred<CampaignTask>();
      const refresh = deferred<CampaignSummary[]>();
      const created = task("created", "Created");
      delete created.task.steps;
      created.task.notes = "Submitted";
      await pick(newTask);
      type(await editor.render(), "Title", "Created");
      type(await editor.render(), "Notes", "Submitted");
      pluginCall
        .mockImplementationOnce(() => create.promise)
        .mockImplementationOnce(() => refresh.promise);
      submit(await editor.render());
      type(await editor.render(), "Notes", "Later");
      await editor.render();
      a.tasks.push(created);
      create.resolve(created);
      await settle();
      expect(calls("listAll")).toHaveLength(2);
      editor.unmount();
      const published = { ...alpha, taskId: "t" };
      await pick(published);
      const opened = await editor.render();
      expect(field(opened, "Title").props.value).toBe("Created");
      if (phase === "conflict")
        a.tasks[4] = {
          ...created,
          digest: "remote",
          task: { ...created.task, notes: "Elsewhere" },
        };
      refresh.resolve(structuredClone([a, b]));
      await settle();
      expect(documentsOf(await show())).toEqual({ labels: ["Created"], selected: "Created" });
      const current = await editor.render();
      expect(field(current, "Notes").props.value).toBe("Later");
      if (phase === "conflict") {
        expect(button(current, "Save").props.disabled).toBe(true);
        expect(notices(current)).toEqual(["This task changed while you were editing it."]);
        const notice = all(current).find((each) => each.props.action)?.props.action;
        (notice as { onClick(): void }).onClick();
        expect(field(await editor.render(), "Notes").props.value).toBe("Elsewhere");
        expect(calls("saveTask")).toHaveLength(1);
      } else {
        type(current, "Title", "Renamed");
        const updated = {
          ...created,
          digest: "updated",
          task: { ...created.task, title: "Renamed", notes: "Later" },
        };
        pluginCall.mockImplementationOnce(async () => {
          a.tasks[4] = updated;
          return updated;
        });
        submit(await editor.render());
        await settle();
        const identity = { id: "w", projectId: "stored", databaseEpoch: 3 };
        expect(calls("saveTask")).toEqual([
          { ...identity, changes: { title: "Created", notes: "Submitted" } },
          {
            ...identity,
            taskId: "t",
            expected: "created",
            changes: { title: "Renamed", notes: "Later" },
          },
        ]);
        editor.unmount();
        await pick({ ...alpha, taskId: "beta" });
        await pick(published);
        const final = await editor.render();
        expect(field(final, "Notes").props.value).toBe("Later");
        expect(field(final, "Title").props.value).toBe("Renamed");
        expect(button(final, "Save").props.disabled).toBe(true);
      }
      editor.unmount();
    },
  );

  it.each([
    "untouched",
    "remounted",
    "typed before close",
    "both typed",
    "matching",
    "different",
    "failure",
  ])("A9 replacement form after submit, %s", async (phase) => {
    const { pick, show, strip, pluginCall, calls, a } = campaignWindow(role);
    const editor = taskEditor(show);
    const create = deferred<CampaignTask>();
    const saved = task("created", "Created");
    saved.task.notes = "Submitted";
    await pick(newTask);
    type(await editor.render(), "Title", "Created");
    type(await editor.render(), "Notes", "Submitted");
    pluginCall.mockImplementationOnce(() => create.promise);
    submit(await editor.render());
    const originalEdit = phase === "typed before close" || phase === "both typed";
    if (originalEdit) type(await editor.render(), "Notes", "Later");
    await editor.render();
    const form = (await show()).documents?.active;
    if (!form) throw new Error("Missing pending form");
    (await strip()).closeDocument(form);
    editor.unmount();
    await show();
    await pick(newTask);
    const replacement = await editor.render();
    expect(button(replacement, "Add").props.disabled).toBe(true);
    const edited = phase === "matching" || phase === "different" || phase === "both typed";
    if (edited) type(replacement, "Notes", "Replacement");
    if (phase === "matching") type(await editor.render(), "Notes", "Submitted");
    await editor.render();
    if (phase === "remounted") {
      editor.unmount();
      await pick({ ...alpha, taskId: "beta" });
    }
    if (phase === "failure") create.reject(new Error("Save refused"));
    else {
      a.tasks.push(saved);
      create.resolve(saved);
    }
    await settle();
    if (phase === "remounted") await pick(newTask);
    const keep = edited || phase === "failure";
    const current = await editor.render();
    expect(field(current, "Title").props.value).toBe(keep ? "Created" : "");
    expect(button(current, "Add").props.disabled).toBe(!keep);
    if (phase === "failure") {
      expect(notices(current)).toEqual(["Save refused."]);
      pluginCall.mockImplementationOnce(async () => {
        a.tasks.push(saved);
        return saved;
      });
      submit(current);
      await settle();
      expect(documentsOf(await show())).toEqual({ labels: ["Created"], selected: "Created" });
    } else {
      editor.unmount();
      await pick({ ...alpha, taskId: "beta" });
      await pick(newTask);
      const reopened = await editor.render();
      expect(field(reopened, "Title").props.value).toBe(keep ? "Created" : "");
      expect(field(reopened, "Notes").props.value).toBe(
        phase === "different" || phase === "both typed" ? "Replacement" : keep ? "Submitted" : "",
      );
      expect(button(reopened, "Add").props.disabled).toBe(!keep);
    }
    if (originalEdit) {
      editor.unmount();
      await pick({ ...alpha, taskId: "t" });
      const published = await editor.render();
      expect(field(published, "Notes").props.value).toBe("Later");
      expect(button(published, "Save").props.disabled).toBe(false);
    }
    expect(calls("saveTask")).toHaveLength(phase === "failure" ? 2 : 1);
    expect(a.tasks).toHaveLength(5);
    editor.unmount();
  });

  it.each(["reorder", "close inactive", "close active", "select file"])(
    "A7 pending history with tab action %s",
    async (action) => {
      const { pick, show, strip, chatAction, state, visit } = campaignWindow(role);
      await pick(alpha);
      const file = await pick({ kind: "file", campaignId: "w", path: "notes.md" });
      const fileId = file.documents?.active;
      const alphaId = (await pick(alpha)).documents?.active;
      if (!fileId || !alphaId) throw new Error("Missing source tabs");
      const history = deferred<undefined>();
      chatAction.mockImplementationOnce(() => history.promise);
      expect((await pick(otherTask)).navigation.busy).toBe(true);
      const actions = await strip();
      if (action === "reorder") actions.moveDocument(alphaId, 1);
      if (action === "close inactive") actions.closeDocument(fileId);
      if (action === "close active") actions.closeDocument(alphaId);
      if (action === "select file") actions.openDocument(fileId);
      const before = documentsOf(await show());
      const superseded = action === "close active" || action === "select file";
      expect(before.selected).toBe(superseded ? "notes.md" : "Alpha");
      history.resolve(undefined);
      const result = await show();
      expect(result.navigation.busy).toBe(false);
      expect(chatAction.mock.calls).toEqual([[{ type: "open", projectId: "live", id: "other" }]]);
      if (superseded) {
        expect(conversationId(state.chat)).toBe(source);
        expect(documentsOf(result)).toEqual(before);
      } else {
        expect(conversationId(state.chat)).toBe("other");
        expect(cardList(result).props.selected).toEqual(otherTask);
        expect(documentsOf(result)).toEqual({ labels: ["Other"], selected: "Other" });
        expect(documentsOf(await visit(source))).toEqual({
          labels: action === "reorder" ? ["notes.md"] : [],
          selected: null,
        });
      }
      expect(documentsOf(await visit("other"))).toEqual({ labels: [], selected: null });
    },
  );

  it.each(["unsaved", "pending", "settled", "discarded", "reverted", "untouched"])(
    "A9 published task across delayed create refresh with %s edit",
    async (phase) => {
      const { show, pick, a, b, pluginCall, calls, visit } = campaignWindow(role);
      const published = { ...alpha, taskId: "t" };
      const editor = taskEditor(show);
      const create = deferred<CampaignTask>();
      const refresh = deferred<CampaignSummary[]>();
      const update = deferred<CampaignTask>();
      const saved = task("created", "Created");
      delete saved.task.steps;
      saved.task.notes = "Submitted";
      await pick(newTask);
      type(await editor.render(), "Title", "Created");
      type(await editor.render(), "Notes", "Submitted");
      pluginCall.mockImplementationOnce(() => create.promise);
      submit(await editor.render());
      type(await editor.render(), "Notes", "Older New notes");
      await editor.render();
      a.tasks.push(saved);
      const snapshot = structuredClone([a, b]);
      pluginCall.mockImplementationOnce(() => refresh.promise);
      create.resolve(saved);
      await settle();
      expect(calls("listAll")).toHaveLength(2);
      editor.unmount();
      await pick(published);
      const opened = await editor.render();
      const latest = phase === "untouched" ? "Older New notes" : "Newest edit";
      if (phase !== "untouched") type(opened, "Notes", latest);
      const changed = await editor.render();
      const cleared = phase === "discarded" || phase === "reverted";
      if (phase === "discarded") click(changed, "Discard Changes");
      if (phase === "reverted") type(changed, "Notes", "Submitted");
      const updated = { ...saved, digest: "updated", task: { ...saved.task, notes: latest } };
      const finishUpdate = async () => {
        a.tasks[4] = updated;
        update.resolve(updated);
        await settle();
      };
      pluginCall.mockImplementationOnce(() => update.promise);
      const submitted = phase === "pending" || phase === "settled";
      if (submitted) submit(changed);
      if (phase === "settled") await finishUpdate();
      await editor.render();
      editor.unmount();
      await pick({ ...alpha, taskId: "beta" });
      refresh.resolve(snapshot);
      await settle();
      expect(documentsOf(await show())).toEqual({ labels: ["Created", "Beta"], selected: "Beta" });
      await pick(published);
      const reopened = await editor.render();
      expect(field(reopened, "Notes").props.value).toBe(cleared ? "Submitted" : latest);
      expect(notices(reopened)).toEqual([]);
      expect(button(reopened, "Save").props.disabled).toBe(submitted || cleared);
      if (cleared) type(reopened, "Notes", latest);
      if (!submitted) submit(await editor.render());
      if (phase !== "settled") await finishUpdate();
      const identity = { id: "w", projectId: "stored", databaseEpoch: 3 };
      expect(calls("saveTask")).toEqual([
        { ...identity, changes: { title: "Created", notes: "Submitted" } },
        { ...identity, taskId: "t", expected: "created", changes: { notes: latest } },
      ]);
      expect(button(await editor.render(), "Save").props.disabled).toBe(true);
      editor.unmount();
      await visit("other");
      expect(documentsOf(await visit(source)).labels).toEqual([]);
      await pick(published);
      const final = await editor.render();
      expect(field(final, "Notes").props.value).toBe(latest);
      expect(button(final, "Save").props.disabled).toBe(true);
      expect(notices(final)).toEqual([]);
      editor.unmount();
    },
  );

  it.each(["b", "c", "settings"])(
    "Fourth A7 latest document after Beta then %s",
    async (choice) => {
      const { show, pick, chatAction, state, visit } = campaignWindow(role);
      await pick(alpha);
      const history = deferred<undefined>();
      chatAction.mockImplementationOnce(() => history.promise);
      expect((await pick(otherTask)).navigation.busy).toBe(true);
      expect(documentsOf(await pick({ ...alpha, taskId: "beta" })).selected).toBe("Beta");
      const last = choice === "b" ? otherTask : { ...otherTask, campaignId: "c", taskId: "third" };
      await pick(last);
      if (choice === "settings") {
        await (await show()).navigation.open({ kind: "page", id: "settings" });
        await show();
      }
      history.resolve(undefined);
      const result = await show();
      expect(result.navigation.busy).toBe(false);
      if (choice === "settings") {
        expect(state.tabs.active).toBe("settings");
        expect(conversationId(state.chat)).toBe(source);
        expect(chatAction).toHaveBeenCalledTimes(1);
        expect(documentsOf(await visit(source)).labels).toEqual(["Alpha", "Beta"]);
        expect(documentsOf(await visit("third")).labels).toEqual([]);
      } else {
        expect(conversationId(state.chat)).toBe(last.taskId);
        expect(cardList(result).props.selected).toEqual(last);
        const title = choice === "b" ? "Other" : "Third";
        expect(documentsOf(result)).toEqual({ labels: [title], selected: title });
        expect(documentsOf(await visit(source))).toEqual({ labels: [], selected: null });
        expect(documentsOf(await visit("other")).labels).toEqual([]);
      }
    },
  );

  it("Fourth A6 distinguishes initial fallback from choosing Relay", async () => {
    const { show, pick, state, visit } = campaignWindow(role);
    await pick(alpha);
    const start = state.chat;
    state.fallback = true;
    expect((await show()).documents).toBeUndefined();
    state.fallback = false;
    expect(state.chat).toBe(start);
    expect(documentsOf(await show())).toEqual({ labels: ["Alpha"], selected: "Alpha" });
    state.fallback = true;
    await show();
    await visit("relay");
    state.fallback = false;
    expect(documentsOf(await visit(source))).toEqual({ labels: [], selected: null });
  });

  for (const mode of ["failed", "superseded", "stale"]) {
    it.each(["clean", "newer"])(
      `Fourth A9 ${mode} read retains %s across remount`,
      async (edit) => {
        const { show, pick, state, a, b, pluginCall, calls } = campaignWindow(role);
        const original = a.tasks[0] as CampaignTask;
        original.modified = "2026-12-01T00:00:00.000Z";
        const saved = {
          ...original,
          digest: "written",
          modified: "2026-12-02T00:00:00.000Z",
          task: { ...original.task, notes: "Submitted" },
        };
        await pick(alpha);
        const editor = taskEditor(show);
        type(await editor.render(), "Notes", "Submitted");
        const refresh = deferred<CampaignSummary[]>();
        const poll = deferred<CampaignSummary[]>();
        pluginCall.mockResolvedValueOnce(saved).mockImplementationOnce(() => refresh.promise);
        submit(await editor.render());
        const pending = await editor.render();
        expect(button(pending, "Discard Changes").props.disabled).toBe(true);
        if (edit === "newer") type(pending, "Notes", "Later");
        await editor.render();
        editor.unmount();
        await pick({ ...alpha, taskId: "beta" });
        if (mode === "superseded") {
          pluginCall.mockImplementationOnce(() => poll.promise);
          state.revision++;
          await show();
          expect(calls("listAll")).toHaveLength(3);
        }
        if (mode === "failed") refresh.reject(new Error("Could not read campaigns."));
        else refresh.resolve(structuredClone([a, b]));
        await settle();
        await pick(alpha);
        const reopened = await editor.render();
        expect(notices(reopened)).toEqual([]);
        expect(field(reopened, "Notes").props.value).toBe(edit === "clean" ? "Submitted" : "Later");
        expect(button(reopened, "Save").props.disabled).toBe(edit === "clean");
        expect(viewed(await show()).props.saved).toEqual(saved);
        poll.resolve(structuredClone([a, b]));
        await settle();
        expect(viewed(await show()).props.saved).toEqual(saved);
        // A later write can even restore the original bytes.
        a.tasks[0] = { ...original, modified: "2026-12-03T00:00:00.000Z" };
        state.revision++;
        const remote = await editor.render();
        expect(notices(remote)).toEqual(
          edit === "clean" ? [] : ["This task changed while you were editing it."],
        );
        expect(field(remote, "Notes").props.value).toBe(edit === "clean" ? "" : "Later");
        expect(button(remote, "Save").props.disabled).toBe(true);
        editor.unmount();
      },
    );
  }

  it("Fourth A9 keeps the second acknowledgement when both reads lag", async () => {
    const { show, pick, state, a, pluginCall, calls } = campaignWindow(role);
    const original = a.tasks[0] as CampaignTask;
    original.modified = "2026-12-01T00:00:00.000Z";
    await pick(alpha);
    const editor = taskEditor(show);
    for (const day of [2, 3]) {
      const notes = `Day ${day}`;
      const saved = {
        ...original,
        digest: notes,
        modified: `2026-12-0${day}T00:00:00.000Z`,
        task: { ...original.task, notes },
      };
      type(await editor.render(), "Notes", notes);
      pluginCall.mockResolvedValueOnce(saved);
      submit(await editor.render());
      await settle();
      const read = await editor.render();
      expect(field(read, "Notes").props.value).toBe(notes);
      expect(button(read, "Save").props.disabled).toBe(true);
    }
    expect(calls("saveTask")[1]).toMatchObject({ taskId: "alpha", expected: "Day 2" });
    editor.unmount();
    a.tasks.shift();
    state.revision++;
    expect(documentsOf(await show())).toEqual({ labels: [], selected: null });
    a.tasks.unshift(original);
    state.revision++;
    expect(viewed(await show()).props.saved).toEqual(original);
  });

  it.each(["database", "access", "remote"])(
    "Fourth A9 respects %s changes during a write",
    async (change) => {
      const { show, pick, base, state, pluginCall, a } = campaignWindow(role);
      await pick(alpha);
      const editor = taskEditor(show);
      type(await editor.render(), "Notes", "Submitted");
      const write = deferred<CampaignTask>();
      pluginCall.mockImplementationOnce(() => write.promise);
      submit(await editor.render());
      type(await editor.render(), "Notes", "Later");
      await editor.render();
      editor.unmount();
      const original = a.tasks[0] as CampaignTask;
      const remote = {
        ...original,
        digest: "remote",
        task: { ...original.task, notes: "Elsewhere" },
      };
      if (change === "database") base.databaseEpoch++;
      if (change === "access") a.tasks.shift();
      else a.tasks[0] = remote;
      state.revision++;
      await show();
      pluginCall.mockRejectedValueOnce(new Error("Could not read campaigns."));
      write.resolve({
        ...original,
        digest: "written",
        task: { ...original.task, notes: "Submitted" },
      });
      await settle();
      if (change === "access") {
        expect(documentsOf(await show())).toEqual({ labels: [], selected: null });
        a.tasks.unshift(remote);
        state.revision++;
        await show();
      }
      await pick(alpha);
      const next = await editor.render();
      expect(viewed(await show()).props.saved).toEqual(remote);
      expect(field(next, "Notes").props.value).toBe(change === "database" ? "Elsewhere" : "Later");
      expect(notices(next)).toEqual(
        change === "database" ? [] : ["This task changed while you were editing it."],
      );
      editor.unmount();
    },
  );

  it.each(["save", "refresh", "exit", "revert"])(
    "Fourth A9 New with typing during %s updates one task",
    async (phase) => {
      const { show, pick, visit, a, b, pluginCall, calls } = campaignWindow(role);
      await pick(newTask);
      const editor = taskEditor(show);
      type(await editor.render(), "Title", "Created");
      type(await editor.render(), "Notes", "Submitted");
      const saved = task("written", "Created");
      delete saved.task.steps;
      saved.task.notes = "Submitted";
      const write = deferred<CampaignTask>();
      const refresh = deferred<CampaignSummary[]>();
      pluginCall.mockImplementationOnce(() => write.promise);
      submit(await editor.render());
      if (phase === "refresh") {
        pluginCall.mockImplementationOnce(() => refresh.promise);
        write.resolve(saved);
        await settle();
        expect(calls("listAll")).toHaveLength(2);
      }
      type(await editor.render(), "Notes", "Later");
      if (phase === "revert") type(await editor.render(), "Notes", "Submitted");
      await editor.render();
      editor.unmount();
      if (phase === "exit") await visit("other");
      a.tasks.push(saved);
      write.resolve(saved);
      refresh.resolve([a, b]);
      await settle();
      if (phase === "exit") {
        expect(documentsOf(await visit(source))).toEqual({ labels: [], selected: null });
        await pick({ ...alpha, taskId: "t" });
      }
      expect(documentsOf(await show())).toEqual({ labels: ["Created"], selected: "Created" });
      const next = await editor.render();
      expect(field(next, "Notes").props.value).toBe(phase === "revert" ? "Submitted" : "Later");
      expect(button(next, "Save").props.disabled).toBe(phase === "revert");
      if (phase === "revert") type(next, "Notes", "Later");
      const updated = { ...saved, digest: "updated", task: { ...saved.task, notes: "Later" } };
      pluginCall.mockImplementationOnce(async () => {
        a.tasks[4] = updated;
        return updated;
      });
      const ready = await editor.render();
      expect(button(ready, "Save").props.disabled).toBe(false);
      submit(ready);
      await settle();
      expect(calls("saveTask")).toEqual([
        {
          id: "w",
          projectId: "stored",
          databaseEpoch: 3,
          changes: { title: "Created", notes: "Submitted" },
        },
        {
          id: "w",
          projectId: "stored",
          databaseEpoch: 3,
          taskId: "t",
          expected: "written",
          changes: { notes: "Later" },
        },
      ]);
      expect(button(await editor.render(), "Save").props.disabled).toBe(true);
      editor.unmount();
    },
  );

  it.each(["other", "alpha"])(
    "Review 1 A7 shares the pending history for the latest B task %s",
    async (taskId) => {
      const { show, pick, chatAction, state, visit } = campaignWindow(role);
      await pick(alpha);
      const history = deferred<undefined>();
      chatAction.mockImplementationOnce(() => history.promise);
      expect((await pick(otherTask)).navigation.busy).toBe(true);
      const last = { ...otherTask, taskId };
      await pick(last);
      history.resolve(undefined);
      const result = await show();
      expect(conversationId(state.chat)).toBe("other");
      expect(cardList(result).props.selected).toEqual(last);
      const title = taskId === "other" ? "Other" : "Alpha";
      expect(documentsOf(result)).toEqual({ labels: [title], selected: title });
      expect(chatAction.mock.calls).toEqual([[{ type: "open", projectId: "live", id: "other" }]]);
      expect(documentsOf(await visit(source))).toEqual({ labels: [], selected: null });
      expect(documentsOf(await visit("other"))).toEqual({ labels: [], selected: null });
    },
  );

  it("Review 1 A7 never takes over an unrelated navigation", async () => {
    const { show, pick, chatAction, state, visit } = campaignWindow(role);
    await pick(alpha);
    const history = deferred<undefined>();
    chatAction.mockImplementationOnce(() => history.promise);
    const open = (await show()).navigation.open({ kind: "conversation", id: "plain" });
    await pick(otherTask);
    history.resolve(undefined);
    expect(await open).toBe(true);
    expect(conversationId(state.chat)).toBe("plain");
    await show();
    expect(documentsOf(await visit("other"))).toEqual({ labels: [], selected: null });
  });

  it.each(["empty", "New", "New then close"])(
    "Review 2 A6 cancels history on %s even with no active document",
    async (choice) => {
      const { show, pick, strip, state, visit, chatAction } = campaignWindow(role);
      await pick(alpha);
      await visit(source);
      const history = deferred<undefined>();
      chatAction.mockImplementationOnce(() => history.promise);
      expect((await pick(otherTask)).navigation.busy).toBe(true);
      const actions = await strip();
      if (choice === "empty") actions.closeTab(source);
      else actions.newTab();
      await show();
      if (choice === "New then close") (await strip()).closeBlank();
      await show();
      history.resolve(undefined);
      const result = await show();
      expect(result.navigation.busy).toBe(false);
      expect(conversationId(state.chat)).toBe(source);
      expect(!!state.tabs.empty).toBe(choice === "empty");
      expect(state.blank).toBe(choice === "New");
      if (state.blank) (await strip()).closeBlank();
      expect(documentsOf(await visit(source))).toEqual({ labels: ["Alpha"], selected: null });
      expect(documentsOf(await visit("other"))).toEqual({ labels: [], selected: null });
    },
  );

  it.each(["project", "creation", "history", "commit", "success"])(
    "Review 3 A7 guards owner provisioning through %s",
    async (phase) => {
      const { show, pick, state, visit, b, chatAction, openProject } = campaignWindow(role);
      state.loaded = false;
      b.projectId = "unloaded";
      const project = deferred<string>();
      const owner = { type: "chat-opened", id: "other", projectId: "live" };
      const creation = deferred<typeof owner>();
      const history = deferred<undefined>();
      const commit = deferred<typeof owner>();
      openProject.mockImplementationOnce(() => project.promise);
      chatAction
        .mockImplementationOnce(() => creation.promise)
        .mockImplementationOnce(() => history.promise)
        .mockImplementationOnce(() => commit.promise);
      await pick(alpha);
      await pick(otherTask);
      expect(openProject).toHaveBeenCalledWith("/second", 3);
      const settings = async () => {
        expect(await (await show()).navigation.open({ kind: "page", id: "settings" })).toBe(true);
        await show();
      };
      if (phase === "project") await settings();
      project.resolve("live");
      await show();
      if (phase === "creation") await settings();
      creation.resolve(owner);
      await show();
      if (phase === "history") await settings();
      history.resolve(undefined);
      await show();
      if (phase === "commit") await settings();
      state.loaded = true;
      commit.resolve(owner);
      const result = await show();
      const actions = chatAction.mock.calls.map(([request]) => request.type);
      if (phase === "success") {
        expect(actions).toEqual(["new", "open", "new"]);
        expect(conversationId(state.chat)).toBe("other");
        expect(cardList(result).props.selected).toEqual(otherTask);
        expect(documentsOf(result)).toEqual({ labels: ["Other"], selected: "Other" });
        expect(documentsOf(await visit(source)).labels).toEqual([]);
      } else {
        expect(actions).toEqual(
          phase === "project"
            ? []
            : phase === "creation"
              ? ["new"]
              : phase === "history"
                ? ["new", "open"]
                : ["new", "open", "new"],
        );
        expect(state.tabs.active).toBe("settings");
        expect(conversationId(state.chat)).toBe(source);
        chatAction.mockReset().mockResolvedValue(undefined);
        expect(documentsOf(await visit(source))).toEqual({ labels: ["Alpha"], selected: null });
        expect(documentsOf(await visit("other"))).toEqual({ labels: [], selected: null });
      }
    },
  );

  for (const phase of ["save", "refresh"]) {
    it.each(["new", "existing", "newer"])(
      `Review 4 A9 remounts %s during ${phase} with one write`,
      async (kind) => {
        const { show, pick, visit, a, b, pluginCall, calls, state } = campaignWindow(role);
        const creating = kind === "new";
        const item = creating ? newTask : alpha;
        await pick(item);
        const editor = taskEditor(show);
        if (creating) type(await editor.render(), "Title", "Created");
        type(await editor.render(), "Notes", "Submitted");
        const write = deferred<CampaignTask>();
        const refresh = deferred<CampaignSummary[]>();
        const saved = creating
          ? task("written", "Created")
          : structuredClone(a.tasks[0] as CampaignTask);
        saved.digest = "written";
        saved.task.notes = "Submitted";
        pluginCall.mockImplementationOnce(() => write.promise);
        submit(await editor.render());
        if (phase === "refresh") {
          pluginCall.mockImplementationOnce(() => refresh.promise);
          write.resolve(saved);
          await settle();
          expect(calls("listAll")).toHaveLength(2);
        }
        editor.unmount();
        await visit("other");
        await visit(source);
        await pick(item);
        const returned = await editor.render();
        const disabled = button(returned, creating ? "Add" : "Save").props.disabled;
        if (kind === "newer") type(returned, "Notes", "Later");
        await editor.render();
        if (creating) a.tasks.push(saved);
        else a.tasks[0] = saved;
        write.resolve(saved);
        refresh.resolve([a, b]);
        await settle();
        expect(calls("saveTask")).toHaveLength(1);
        if (creating) {
          expect(documentsOf(await show())).toEqual({ labels: [], selected: null });
          await pick(newTask);
          editor.unmount();
          expect(field(await editor.render(), "Title").props.value).toBe("");
        } else {
          const current = await editor.render();
          expect(notices(current)).toEqual([]);
          expect(field(current, "Notes").props.value).toBe(
            kind === "newer" ? "Later" : "Submitted",
          );
          expect(button(current, "Save").props.disabled).toBe(kind !== "newer");
          if (kind === "newer") {
            a.tasks[0] = { ...saved, digest: "foreign" };
            state.revision++;
            expect(notices(await editor.render())).toEqual([
              "This task changed while you were editing it.",
            ]);
          }
        }
        expect(disabled).toBe(true);
        editor.unmount();
      },
    );

    it(`Review 5 A9 restores the old text typed during ${phase} against the acknowledged version`, async () => {
      const { show, pick, visit, a, b, pluginCall, calls } = campaignWindow(role);
      const before = a.tasks[0] as CampaignTask;
      before.task.notes = "First";
      await pick(alpha);
      const editor = taskEditor(show);
      type(await editor.render(), "Notes", "Submitted");
      const saved = {
        ...before,
        digest: "written",
        task: { ...before.task, notes: "Submitted" },
      };
      const write = deferred<CampaignTask>();
      const refresh = deferred<CampaignSummary[]>();
      pluginCall.mockImplementationOnce(() => write.promise);
      submit(await editor.render());
      if (phase === "refresh") {
        pluginCall.mockImplementationOnce(() => refresh.promise);
        write.resolve(saved);
        await settle();
        expect(calls("listAll")).toHaveLength(2);
      }
      type(await editor.render(), "Notes", "First");
      await editor.render();
      editor.unmount();
      await visit("other");
      a.tasks[0] = saved;
      write.resolve(saved);
      refresh.resolve([a, b]);
      await settle();
      await visit(source);
      await pick(alpha);
      const reopened = await editor.render();
      expect(field(reopened, "Notes").props.value).toBe("First");
      expect(notices(reopened)).toEqual([]);
      expect(button(reopened, "Save").props.disabled).toBe(false);
      pluginCall.mockResolvedValueOnce({ ...before, digest: "restored" });
      a.tasks[0] = { ...before, digest: "restored" };
      submit(reopened);
      await settle();
      expect(calls("saveTask")).toHaveLength(2);
      expect(calls("saveTask")[1]).toMatchObject({
        expected: "written",
        changes: { notes: "First" },
      });
      expect(button(await editor.render(), "Save").props.disabled).toBe(true);
      editor.unmount();
    });

    it.each(["enter", "depart", "file"])(
      `Review 6 A9 foreground B New during ${phase} then %s`,
      async (choice) => {
        const { show, pick, visit, a, b, pluginCall, calls } = campaignWindow(role);
        await pick(alpha);
        await pick({ kind: "home", campaignId: "b" });
        await pick({ ...newTask, campaignId: "b" });
        const editor = taskEditor(show);
        type(await editor.render(), "Title", "Created");
        const saved = task("written", "Created");
        const write = deferred<CampaignTask>();
        const refresh = deferred<CampaignSummary[]>();
        pluginCall.mockImplementationOnce(() => write.promise);
        submit(await editor.render());
        if (phase === "refresh") {
          pluginCall.mockImplementationOnce(() => refresh.promise);
          write.resolve(saved);
          await settle();
          expect(calls("listAll")).toHaveLength(2);
        }
        editor.unmount();
        expect(documentsOf(await visit("other"))).toEqual({
          labels: ["Campaign Home", "Add task"],
          selected: null,
        });
        if (choice === "depart") {
          expect(documentsOf(await visit(source)).labels).toEqual([]);
          await visit("other");
        }
        if (choice === "file") await pick({ kind: "file", campaignId: "b", path: "notes.md" });
        b.tasks.push(saved);
        write.resolve(saved);
        refresh.resolve([a, b]);
        await settle();
        expect(documentsOf(await show())).toEqual({
          labels:
            choice === "depart"
              ? ["Campaign Home"]
              : choice === "file"
                ? ["Campaign Home", "Created", "notes.md"]
                : ["Campaign Home", "Created"],
          selected: choice === "file" ? "notes.md" : null,
        });
        expect(calls("saveTask")).toHaveLength(1);
        await visit(source);
        expect(documentsOf(await visit("other"))).toEqual({
          labels: choice === "file" ? ["Campaign Home", "notes.md"] : ["Campaign Home"],
          selected: null,
        });
      },
    );
  }

  it("Review 4 A9 releases the remounted form on rejection and allows retry", async () => {
    const { show, pick, visit, pluginCall, calls, a } = campaignWindow(role);
    await pick(newTask);
    const editor = taskEditor(show);
    type(await editor.render(), "Title", "Created");
    const write = deferred<CampaignTask>();
    pluginCall.mockImplementationOnce(() => write.promise);
    submit(await editor.render());
    editor.unmount();
    await visit("other");
    await visit(source);
    await pick(newTask);
    const pending = await editor.render();
    write.reject(new Error("Rejected"));
    await settle();
    const retry = await editor.render();
    expect(notices(retry)).toEqual(["Rejected."]);
    expect(button(pending, "Add").props.disabled).toBe(true);
    expect(button(retry, "Add").props.disabled).toBe(false);
    const saved = task("created", "Created");
    a.tasks.push(saved);
    pluginCall.mockResolvedValueOnce(saved);
    submit(retry);
    await settle();
    expect(calls("saveTask")).toHaveLength(2);
    expect(documentsOf(await show())).toEqual({ labels: ["Created"], selected: "Created" });
    editor.unmount();
  });

  it.each(["ready", "cancel"])(
    "A7 waits for late membership after owner history succeeds: %s",
    async (phase) => {
      const { show, pick, strip, visit, state, a, b, pluginCall, chatAction } =
        campaignWindow(role);
      await pick(alpha);
      const membership = deferred<CampaignSummary[]>();
      pluginCall.mockImplementationOnce(() => membership.promise);
      state.revision++;
      await show();
      const history = deferred<undefined>();
      chatAction.mockImplementationOnce(() => history.promise);
      await pick(otherTask);
      await pick({ ...otherTask, taskId: "alpha" });
      history.resolve(undefined);
      const waiting = await show();
      expect(conversationId(state.chat)).toBe("other");
      expect(documentsOf(waiting)).toEqual({ labels: [], selected: null });
      if (phase === "cancel") {
        (await strip()).newTab();
        await show();
        (await strip()).closeBlank();
        await visit(source);
      }
      membership.resolve([a, b]);
      const result = await show();
      if (phase === "cancel") {
        expect(documentsOf(result)).toEqual({ labels: ["Alpha"], selected: null });
        expect(documentsOf(await visit("other"))).toEqual({ labels: [], selected: null });
      } else {
        expect(cardList(result).props.selected).toEqual({ ...otherTask, taskId: "alpha" });
        expect(documentsOf(result)).toEqual({ labels: ["Alpha"], selected: "Alpha" });
        expect(documentsOf(await visit(source)).labels).toEqual([]);
      }
    },
  );

  it.each(["failure", "replacement", "closed replacement"])(
    "A9 keeps the intended edit through %s while a write is pending",
    async (phase) => {
      const { show, pick, visit, pluginCall, calls, a } = campaignWindow(role);
      const original = a.tasks[0] as CampaignTask;
      original.task.notes = "First";
      const replacing = phase !== "failure";
      await pick(replacing ? newTask : alpha);
      const editor = taskEditor(show);
      if (replacing) type(await editor.render(), "Title", "Created");
      type(await editor.render(), "Notes", "Submitted");
      const write = deferred<CampaignTask>();
      pluginCall.mockImplementationOnce(() => write.promise);
      submit(await editor.render());
      await editor.render();
      if (replacing) {
        const form = (await show()).documents;
        if (!form?.active) throw new Error("Missing form");
        form.act({ type: "close", id: form.active });
        editor.unmount();
        await pick(newTask);
        const replacement = await editor.render();
        expect(button(replacement, "Add").props.disabled).toBe(true);
        type(replacement, "Notes", "Replacement");
        await editor.render();
        if (phase === "closed replacement") {
          const next = (await show()).documents;
          if (!next?.active) throw new Error("Missing replacement");
          next.act({ type: "close", id: next.active });
          editor.unmount();
          await show();
        }
        const saved = task("written", "Created");
        a.tasks.push(saved);
        write.resolve(saved);
        await settle();
        if (phase === "closed replacement") await pick(newTask);
        const next = await editor.render();
        expect(field(next, "Notes").props.value).toBe("Replacement");
        expect(button(next, "Add").props.disabled).toBe(false);
        expect(documentsOf(await show())).toEqual({ labels: ["Add task"], selected: "Add task" });
      } else {
        type(await editor.render(), "Notes", "First");
        await editor.render();
        editor.unmount();
        await visit("other");
        write.reject(new Error("Save refused"));
        await settle();
        await visit(source);
        await pick(alpha);
        const reopened = await editor.render();
        expect(field(reopened, "Notes").props.value).toBe("First");
        expect(button(reopened, "Save").props.disabled).toBe(true);
        expect(notices(reopened)).toEqual([]);
      }
      expect(calls("saveTask")).toHaveLength(1);
      editor.unmount();
    },
  );

  it.each(["new save", "new refresh", "existing save", "existing refresh"])(
    "A9 preserves newer notes in the mounted editor during %s",
    async (phase) => {
      const { show, visit, target, other, choose, a, b, app, pluginCall, calls } =
        linkedCampaigns(role);
      const creating = phase.startsWith("new");
      await visit(target);
      if (creating) call(cardList(await show()), "onItem", { kind: "new-task", campaignId: "w" });
      else await choose("alpha");
      const editor = taskEditor(show);
      if (creating) type(await editor.render(), "Title", "Created");
      type(await editor.render(), "Notes", "Submitted");
      const saved = creating ? task("new", "Created") : structuredClone(a.tasks[0] as CampaignTask);
      saved.task.notes = "Submitted";
      saved.digest = "written";
      const write = deferred<CampaignTask>();
      const refresh = deferred<CampaignSummary[]>();
      pluginCall.mockImplementationOnce(() => write.promise);
      submit(await editor.render());
      if (creating) a.tasks.push(saved);
      else a.tasks[0] = saved;
      if (phase.endsWith("refresh")) {
        pluginCall.mockImplementationOnce(() => refresh.promise);
        write.resolve(saved);
        await settle();
        expect(calls("listAll")).toHaveLength(2);
      }
      const pending = await editor.render();
      expect(field(pending, "Notes").props.disabled).not.toBe(true);
      type(pending, "Notes", "Typed later");
      expect(field(await editor.render(), "Notes").props.value).toBe("Typed later");
      write.resolve(saved);
      refresh.resolve([a, b]);
      await settle();
      if (creating) editor.unmount();
      const result = await editor.render();
      expect(field(result, "Notes").props.value).toBe("Typed later");
      expect(notices(result)).toEqual([]);
      expect(button(result, "Save").props.disabled).toBe(false);
      editor.unmount();
      await visit(other);
      await visit(target);
      await choose(creating ? "t" : "alpha");
      const reopened = await editor.render();
      expect(field(reopened, "Notes").props.value).toBe("Typed later");
      expect(notices(reopened)).toEqual([]);
      if (!creating) {
        a.tasks[0] = { ...saved, digest: "remote", task: { ...saved.task, notes: "Elsewhere" } };
        app.changed();
        const conflict = await editor.render();
        expect(notices(conflict)).toEqual(["This task changed while you were editing it."]);
        expect(field(conflict, "Notes").props.value).toBe("Typed later");
        expect(button(conflict, "Save").props.disabled).toBe(true);
      }
      const request = {
        projectId: "stored",
        databaseEpoch: 3,
        id: "w",
        changes: { notes: "Submitted", ...(creating ? { title: "Created" } : {}) },
        ...(creating ? {} : { taskId: "alpha", expected: "Alpha" }),
      };
      expect(calls("saveTask")).toEqual([request]);
      editor.unmount();
    },
  );

  it.each(["save", "refresh", "failure", "newer", "discard", "conflict"])(
    "A9 settles an unmounted existing edit after %s",
    async (phase) => {
      const { show, visit, target, other, choose, a, b, app, pluginCall, calls } =
        linkedCampaigns(role);
      await visit(target);
      await choose("alpha");
      const editor = taskEditor(show);
      type(await editor.render(), "Notes", "Submitted");
      const write = deferred<CampaignTask>();
      const refresh = deferred<CampaignSummary[]>();
      pluginCall.mockImplementationOnce(() => write.promise);
      submit(await editor.render());
      const saved = structuredClone(a.tasks[0] as CampaignTask);
      saved.task.notes = "Submitted";
      saved.digest = "written";
      if (phase === "refresh") {
        pluginCall.mockImplementationOnce(() => refresh.promise);
        write.resolve(saved);
        await settle();
        expect(calls("listAll")).toHaveLength(2);
      }
      editor.unmount();
      await visit(other);
      if (phase === "newer" || phase === "discard") {
        await visit(target);
        await choose("alpha");
        expect(button(await editor.render(), "Discard Changes").props.disabled).toBe(true);
        type(await editor.render(), "Notes", "Newer edit");
        await editor.render();
        editor.unmount();
        await visit(other);
      }
      if (phase === "failure" || phase === "conflict") {
        write.reject(new Error("Save refused"));
        if (phase === "conflict") {
          a.tasks[0] = { ...saved, digest: "remote", task: { ...saved.task, notes: "Elsewhere" } };
          app.changed();
        }
      } else {
        a.tasks[0] = saved;
        write.resolve(saved);
        refresh.resolve([a, b]);
      }
      await settle();
      expect(documentsOf(await visit(target))).toEqual({ labels: [], selected: null });
      await choose("alpha");
      const reopened = await editor.render();
      expect(field(reopened, "Notes").props.value).toBe(
        phase === "newer" || phase === "discard" ? "Newer edit" : "Submitted",
      );
      const conflict = phase === "conflict";
      expect(notices(reopened)).toEqual(
        conflict ? ["This task changed while you were editing it."] : [],
      );
      expect(button(reopened, "Save").props.disabled).toBe(
        phase !== "failure" && phase !== "newer" && phase !== "discard",
      );
      if (phase === "discard") {
        expect(button(reopened, "Discard Changes").props.disabled).toBe(false);
        click(reopened, "Discard Changes");
        expect(field(await editor.render(), "Notes").props.value).toBe("Submitted");
        expect(button(await editor.render(), "Save").props.disabled).toBe(true);
      }
      if (phase === "newer") {
        // Our own acknowledgement advances the base. Only a different revision conflicts.
        expect(viewed(await show()).props.saved).toEqual(saved);
        a.tasks[0] = { ...saved, digest: "remote", task: { ...saved.task, notes: "Elsewhere" } };
        app.changed();
        const remote = await editor.render();
        expect(field(remote, "Notes").props.value).toBe("Newer edit");
        expect(notices(remote)).toEqual(["This task changed while you were editing it."]);
        expect(button(remote, "Save").props.disabled).toBe(true);
      }
      expect(calls("saveTask")).toEqual([
        {
          projectId: "stored",
          databaseEpoch: 3,
          id: "w",
          taskId: "alpha",
          expected: "Alpha",
          changes: { notes: "Submitted" },
        },
      ]);
      editor.unmount();
    },
  );

  it.each(["task", "file", "form", "departed", "refresh"])(
    "A2/A9 reuses a polled task with %s selected",
    async (selection) => {
      const { app, show, visit, target, other, a, choose, pluginCall, calls } =
        linkedCampaigns(role);
      await visit(target);
      const open = async (item: object) =>
        call(cardList(await show()), "onItem", { ...item, campaignId: "w" });
      await open({ kind: "file", path: "first.md" });
      await open({ kind: "new-task" });
      const original = viewed(await show());
      const write = deferred<CampaignTask>();
      pluginCall.mockImplementationOnce(() => write.promise);
      const pending = call(original, "onSave", { title: "Created" }, undefined);
      const saved = task("created", "Created");
      const refresh = deferred<CampaignSummary[]>();
      if (selection === "refresh") {
        pluginCall.mockImplementationOnce(() => refresh.promise);
        write.resolve(saved);
        await settle();
        expect(calls("listAll")).toHaveLength(2);
      }
      a.tasks.push(saved);
      app.changed();
      await show();
      await open({ kind: "file", path: "last.md" });
      const polled = await choose("t");
      const taskId = polled.documents?.active;
      expect(documentsOf(polled)).toEqual({
        labels: ["first.md", "Add task", "last.md", "Created"],
        selected: "Created",
      });
      if (selection === "file") await open({ kind: "file", path: "last.md" });
      if (selection === "form") await open({ kind: "new-task" });
      if (selection === "departed") {
        await visit(other);
        await visit(target);
        await choose("t");
      }
      const before = await show();
      write.resolve(saved);
      refresh.resolve([a]);
      await pending;
      const after = await show();
      expect(documentsOf(after)).toEqual({
        labels: ["first.md", "last.md", "Created"],
        selected: selection === "file" ? "last.md" : "Created",
      });
      expect(after.documents?.active).toBe(
        selection === "form" ? taskId : before.documents?.active,
      );
      expect(after.documents?.tabs.map((tab) => tab.id)).toEqual(
        before.documents?.tabs.filter((tab) => tab.label !== "Add task").map((tab) => tab.id),
      );
      expect(calls("saveTask")).toHaveLength(1);
    },
  );

  it("A6 keeps the confirmed chat under another Home until a real departure", async () => {
    const { show, pick, visit, state, chatAction } = campaignWindow(role);
    const original = state.chat;
    const alpha = { kind: "task", campaignId: "w", taskId: "alpha" };
    const other = { kind: "task", campaignId: "b", taskId: "other" };
    const home = { kind: "home", campaignId: "b" };
    await pick(alpha);
    const front = await pick(home);
    expect(viewed(front).type).toBe(CampaignHome);
    expect(front.sidecarHome).toMatchObject({ campaign: "w" });
    expect(cardList(front).props.selected).toEqual(home);
    call(viewed(front), "onItem", other);
    const linked = await show();
    expect(documentsOf(linked)).toEqual({ labels: ["Campaign Home", "Other"], selected: "Other" });
    expect(cardList(linked).props.selected).toEqual(other);
    expect(state.chat).toBe(original);
    expect(chatAction).not.toHaveBeenCalled();
    const source = role === "Work Owner" ? "owner" : "side";
    expect(documentsOf(await visit(source))).toEqual({ labels: ["Alpha"], selected: null });
    await pick(home);
    expect(cardList(await pick(alpha)).props.selected).toEqual(alpha);
    expect(state.chat).toBe(original);
    await pick(home);
    expect(documentsOf(await visit("other"))).toEqual({
      labels: ["Campaign Home", "Other"],
      selected: null,
    });
    expect(documentsOf(await visit(source))).toEqual({ labels: [], selected: null });
    expect(documentsOf(await visit("other"))).toEqual({
      labels: ["Campaign Home"],
      selected: null,
    });
  });

  it("A6 resets foreground and underlying tabs with the database epoch", async () => {
    const { show, visit, target, choose, base } = linkedCampaigns(role);
    await visit(target);
    await choose("alpha");
    call(cardList(await show()), "onItem", { kind: "home", campaignId: "b" });
    expect(viewed(await show()).type).toBe(CampaignHome);
    base.databaseEpoch++;
    expect(documentsOf(await show())).toEqual({ labels: [], selected: null });
    expect(documentsOf(await choose("beta"))).toEqual({ labels: ["Beta"], selected: "Beta" });
  });

  it("A7 cancels the obsolete owner history load when Beta wins", async () => {
    const { show, pick, state, visit, chatAction } = campaignWindow(role);
    const source = state.chat;
    await pick({ kind: "task", campaignId: "w", taskId: "alpha" });
    const history = deferred<undefined>();
    chatAction.mockImplementationOnce(() => history.promise);
    const loading = await pick({ kind: "task", campaignId: "b", taskId: "other" });
    expect(loading.navigation.busy).toBe(true);
    expect(chatAction).toHaveBeenCalledWith({ type: "open", projectId: "live", id: "other" });
    await pick({ kind: "task", campaignId: "w", taskId: "beta" });
    history.resolve(undefined);
    const settled = await show();
    expect(settled.navigation.busy).toBe(false);
    expect(state.chat).toBe(source);
    expect(documentsOf(settled)).toEqual({ labels: ["Alpha", "Beta"], selected: "Beta" });
    expect(documentsOf(await visit("other"))).toEqual({ labels: [], selected: null });
    expect(documentsOf(await visit("owner"))).toEqual({ labels: [], selected: null });
  });

  it.each([
    [{ kind: "task", taskId: "other" }, "Other"],
    [{ kind: "pull", number: 8 }, "PR 8"],
    [{ kind: "new-task" }, "Add task"],
  ] as const)("A6/A7 dismisses New only for successful sidebar arrival %j", async (item, label) => {
    const { show, pick, state, visit, b, chatAction } = campaignWindow(role);
    b.pullRequests = [{ number: 8, title: "Review" } as CampaignPull];
    const alpha = await pick({ kind: "task", campaignId: "w", taskId: "alpha" });
    alpha.documents?.act({ type: "leave" });
    state.blank = true;
    expect(documentsOf(await show())).toEqual({ labels: ["Alpha"], selected: null });
    const request = { ...item, campaignId: "b" };
    chatAction.mockRejectedValueOnce(new Error("History unavailable"));
    expect(documentsOf(await pick(request))).toEqual({ labels: ["Alpha"], selected: null });
    expect(state.blank).toBe(true);
    const arrival = await pick(request);
    expect(state.blank).toBe(false);
    expect(documentsOf(arrival)).toEqual({ labels: [label], selected: label });
    expect(cardList(await show()).props.selected).toEqual(request);
    expect(documentsOf(await visit("owner"))).toEqual({ labels: [], selected: null });
  });

  it.each(["plain", "other"])(
    "A6 ignores a missing selected run over %s until real departure",
    async (fallback) => {
      const { show, state, visit, pick } = campaignWindow(role);
      await visit(fallback);
      expect((await visit("sub")).workerId).toBe("sub");
      await pick({ kind: "task", campaignId: "w", taskId: "alpha" });
      state.listed = false;
      expect((await show()).workerId).toBeUndefined();
      expect(conversationId(state.chat)).toBe(fallback);
      state.listed = true;
      const restored = await show();
      expect(restored.workerId).toBe("sub");
      expect(documentsOf(restored)).toEqual({ labels: ["Alpha"], selected: "Alpha" });
      await visit(fallback);
      expect(documentsOf(await visit("sub"))).toEqual({ labels: [], selected: null });
    },
  );

  it.each(["save", "refresh", "return", "replace", "edit", "failure"])(
    "A9 handles delayed New task completion across exit and %s",
    async (phase) => {
      const { show, pick, visit, a, b, pluginCall, calls } = campaignWindow(role);
      await pick(newTask);
      const editor = taskEditor(show);
      type(await editor.render(), "Title", "Created");
      const saved = task("written", "Created");
      const save = deferred<CampaignTask>();
      const refresh = deferred<CampaignSummary[]>();
      pluginCall.mockImplementationOnce(() => save.promise);
      submit(await editor.render());
      if (phase === "refresh") {
        pluginCall.mockImplementationOnce(() => refresh.promise);
        save.resolve(saved);
        await settle();
        expect(calls("listAll")).toHaveLength(2);
      }
      editor.unmount();
      await visit("other");
      if (phase === "return" || phase === "replace" || phase === "edit") {
        const back = await visit(source);
        expect(documentsOf(back)).toEqual({ labels: ["Add task"], selected: null });
        if (phase !== "return") {
          if (phase === "replace") back.documents?.act({ type: "close", id: -1 });
          await pick(newTask);
          type(await editor.render(), "Notes", "Newer");
          await editor.render();
        }
      }
      if (phase === "failure") {
        save.reject(new Error("Write failed"));
        await settle();
        await visit(source);
        await pick(newTask);
        const retry = await editor.render();
        expect(field(retry, "Title").props.value).toBe("Created");
        expect(button(retry, "Add").props.disabled).toBe(false);
      } else {
        a.tasks.push(saved);
        save.resolve(saved);
        refresh.resolve(structuredClone([a, b]));
        await settle();
        if (phase === "replace") {
          expect(documentsOf(await show())).toEqual({ labels: ["Add task"], selected: "Add task" });
          const separate = await editor.render();
          expect(field(separate, "Notes").props.value).toBe("Newer");
          expect(button(separate, "Add").props.disabled).toBe(false);
        } else {
          editor.unmount();
          const back = phase === "return" || phase === "edit" ? await show() : await visit(source);
          expect(documentsOf(back)).toEqual({ labels: [], selected: null });
          await visit("other");
          expect(documentsOf(await visit(source))).toEqual({ labels: [], selected: null });
          await pick({ ...alpha, taskId: "t" });
          const reopened = await editor.render();
          expect(field(reopened, "Notes").props.value).toBe(phase === "edit" ? "Newer" : "");
          expect(button(reopened, "Save").props.disabled).toBe(phase !== "edit");
        }
      }
      expect(calls("saveTask")).toHaveLength(1);
      editor.unmount();
    },
  );

  it("A8 forgets a hidden task while keeping the temporarily missing pull request", async () => {
    const { a, app, visit, target, other, show, choose } = linkedCampaigns(role);
    const pull = { number: 8, title: "Review" } as CampaignPull;
    a.pullRequests = [pull];
    await visit(target);
    const open = async (item: object) =>
      call(cardList(await show()), "onItem", { ...item, campaignId: "w" });
    await open({ kind: "file", path: "a.md" });
    await open({ kind: "pull", number: 8 });
    await open({ kind: "new-task" });
    await choose("alpha");
    const original = a.tasks;
    a.tasks = original.slice(1);
    a.pullRequests = [];
    app.changed();
    expect(documentsOf(await show())).toEqual({ labels: ["a.md", "Add task"], selected: null });
    await visit(other);
    a.tasks = original;
    a.pullRequests = [pull];
    app.changed();
    expect(documentsOf(await visit(target))).toEqual({
      labels: ["a.md", "PR 8", "Add task"],
      selected: null,
    });
    expect(documentsOf(await choose("alpha"))).toEqual({
      labels: ["a.md", "PR 8", "Add task", "Alpha"],
      selected: "Alpha",
    });
  });

  it("A4 ignores an old membership response after a rapid return and reopen", async () => {
    const { visit, choose, app, pluginCall, show, target, other } = linkedCampaigns(role);
    await visit(target);
    await choose("alpha");
    const delayed = deferred<CampaignSummary[]>();
    pluginCall.mockImplementationOnce(async (_plugin, method) => {
      expect(method).toBe("listAll");
      return delayed.promise;
    });
    app.changed();
    await show();
    app.changed();
    await visit(other);
    expect(documentsOf(await visit(target)).labels).toEqual([]);
    await choose("alpha");
    delayed.resolve([summary({ id: "b" })]);
    expect(documentsOf(await show())).toEqual({ labels: ["Alpha"], selected: "Alpha" });
  });

  it("A5 leaves for a project chat directly and through history", async () => {
    const { app, target, side, visit, choose, show } = linkedCampaigns(role);
    const plain = { kind: "project", run: { id: "plain", status: "idle", pending: [] } };
    const history = new NavigationRecorder({ page: "chat", chat: "plain" });
    const enter = role === "Work Owner" ? side : app.owner;
    const ordinary = async () => {
      await app.open({ kind: "conversation", id: "plain" });
      app.state.openedChat = "plain";
      app.show(plain);
      expect((await show()).activeTarget).toEqual({ section: "chats", key: "chat:plain" });
      history.observe({ page: "chat", chat: "plain" });
    };
    await visit(target);
    call(cardList(await show()), "onItem", { kind: "file", campaignId: "w", path: "a.md" });
    await choose("alpha");
    await ordinary();
    const back = await visit(enter);
    expect(back.activeTarget?.key).toBe(enter === side ? "campaign:s" : "campaign:owner");
    expect(documentsOf(back)).toEqual({ labels: ["a.md"], selected: null });
    history.observe({ page: "chat", chat: enter === side ? "side" : "owner" });
    await choose("alpha");
    history.go(
      -1,
      () => true,
      async (entry) => {
        expect(entry.chat).toBe("plain");
        await ordinary();
      },
    );
    await vi.waitFor(() => expect(history.settled).toBe(true));
    expect(documentsOf(await visit(target))).toEqual({ labels: ["a.md"], selected: null });
  });

  it("A6 waits through a page, New, Relay fallback, failure and unknown membership", async () => {
    const { app, target, visit, choose, show, navigation, other, pluginCall, a, b } =
      linkedCampaigns(role);
    await visit(target);
    await choose("alpha");
    const retained = async () => expect(documentsOf(await visit(target)).labels).toEqual(["Alpha"]);
    const relay = { kind: "relay", conversationId: "relay" };
    app.state.shown = false;
    app.show(relay);
    await show();
    app.state.shown = true;
    await retained();
    app.state.blank = true;
    app.state.openedChat = "relay:";
    app.show(relay);
    await show();
    app.state.blank = false;
    await retained();
    await app.open({ kind: "conversation", id: "other" });
    app.show(relay);
    await show();
    await retained();
    navigation.pending = true;
    app.show(other);
    app.state.openedChat = "other";
    await show();
    navigation.pending = false;
    navigation.open.mockResolvedValueOnce(false);
    expect(await app.open({ kind: "conversation", id: "other" })).toBe(false);
    await retained();
    app.show({ kind: "relay", customAgentId: "unknown", conversationId: "unlisted" });
    app.state.openedChat = "relay:unknown";
    await show();
    await retained();
    const delayed = deferred<CampaignSummary[]>();
    pluginCall.mockImplementationOnce(() => delayed.promise);
    app.changed();
    await show();
    await visit(other);
    await retained();
    delayed.resolve([a, b]);
    expect(documentsOf(await show()).labels).toEqual(["Alpha"]);
    await visit(other);
    expect(documentsOf(await visit(target)).labels).toEqual([]);
  });

  it("A6 waits for missing worker ownership, then honors the resolved parent", async () => {
    const { a, app, visit, target, choose, show, ordinary } = linkedCampaigns(role);
    // A known run alone does not identify the worker's campaign. No task supplies a fallback.
    for (const entry of a.tasks) entry.task.agents = [];
    await visit(target);
    await choose("alpha");
    app.owner.workers = [];
    await visit(app.owner, "sub");
    app.owner.workers = ["sub"];
    expect(documentsOf(await show())).toEqual({ labels: ["Alpha"], selected: null });
    expect(documentsOf(await visit(target)).labels).toEqual(["Alpha"]);

    // An ordinary chat explicitly listing this worker does establish a departure.
    app.owner.workers = [];
    await visit(app.owner, "sub");
    ordinary.workers = ["sub"];
    await show();
    expect(documentsOf(await visit(target))).toEqual({ labels: [], selected: null });
  });

  it("A6 waits for the replacement after close and keeps tasks on the default page", async () => {
    const { app, target, side, other, visit, choose, show } = linkedCampaigns(role);
    const same = target === side ? app.owner : side;
    const close = async (replacement: object | undefined, background = false) => {
      const current = await show();
      const entries = (replacement ? ["selected", "replacement"] : ["selected"]).map((id) => ({
        kind: "chat" as const,
        id,
        kept: true,
      }));
      let tabs: MainTabs = { entries };
      const actions = workAreaActions({
        tabs,
        shown: "selected",
        displayed: "selected",
        extra: current.documents,
        dispatch: (action) => {
          tabs = updateMainTabs(tabs, action);
        },
        open: async () => {
          if (!replacement) throw new Error("No replacement");
          await visit(replacement);
          return true;
        },
        clear: () => {
          app.state.shown = false;
        },
        showChats: vi.fn(),
        showPage: vi.fn(),
      });
      actions.closeTab(background ? "replacement" : "selected");
      await vi.waitFor(() =>
        expect(tabs.entries.map((tab) => tab.id)).toEqual(
          background ? ["selected"] : replacement ? ["replacement"] : [],
        ),
      );
    };
    await visit(target);
    await choose("alpha");
    await close(other, true);
    expect(documentsOf(await show()).labels).toEqual(["Alpha"]);
    await close(undefined);
    await show();
    app.state.shown = true;
    expect(documentsOf(await visit(target)).labels).toEqual(["Alpha"]);
    await close(same);
    expect(documentsOf(await show())).toEqual({ labels: ["Alpha"], selected: null });
    await close(other);
    expect(documentsOf(await visit(target)).labels).toEqual([]);
  });

  it("A7 selects only the requested task on direct switches with matching titles", async () => {
    const { app, target, other, visit, choose, show } = linkedCampaigns(role);
    await visit(other);
    await choose("other", "b");
    await visit(target);
    await choose("alpha");
    await choose("alpha", "b");
    app.show(other);
    const arrival = await show();
    expect(documentsOf(arrival)).toEqual({ labels: ["Alpha"], selected: "Alpha" });
    expect(cardList(arrival).props.selected).toEqual({
      kind: "task",
      campaignId: "b",
      taskId: "alpha",
    });
    expect(documentsOf(await choose("alpha", "b"))).toEqual({
      labels: ["Alpha"],
      selected: "Alpha",
    });
    await choose("beta");
    app.show(app.owner);
    const back = await show();
    expect(documentsOf(back)).toEqual({ labels: ["Beta"], selected: "Beta" });
    expect(cardList(back).props.selected).toEqual({
      kind: "task",
      campaignId: "w",
      taskId: "beta",
    });
    expect(documentsOf(await visit(other))).toEqual({ labels: [], selected: null });
  });

  it("A7 a later normal open of the same owner supersedes a pending task", async () => {
    const { a, b, app, target, other, visit, choose, show, pluginCall } = linkedCampaigns(role);
    await visit(target);
    await choose("alpha");
    const delayed = deferred<CampaignSummary[]>();
    pluginCall.mockImplementationOnce(() => delayed.promise);
    app.changed();
    await show();
    await choose("other", "b");
    app.show(other);
    await show();
    await visit(other);
    delayed.resolve([a, b]);
    expect(documentsOf(await show())).toEqual({ labels: [], selected: null });
    expect(documentsOf(await choose("other", "b"))).toEqual({
      labels: ["Other"],
      selected: "Other",
    });
  });

  it.each(["reject", "false", "supersede"])(
    "A7 leaves no provisional tab after %s",
    async (failure) => {
      const { target, other, visit, choose, show, navigation, chatAction, notify } =
        linkedCampaigns(role);
      await visit(other);
      call(cardList(await show()), "onItem", { kind: "file", campaignId: "b", path: "kept.md" });
      await visit(target);
      await choose("alpha");
      const delayed = deferred<boolean>();
      navigation.open.mockImplementationOnce(() => delayed.promise);
      await choose("alpha", "b");
      if (failure === "supersede") {
        await choose("beta");
        delayed.resolve(true);
      } else if (failure === "reject") delayed.reject(new Error("Unavailable"));
      else delayed.resolve(false);
      const source = await show();
      expect(documentsOf(source).labels).toEqual(
        failure === "supersede" ? ["Alpha", "Beta"] : ["Alpha"],
      );
      expect(documentsOf(source).selected).toBe(failure === "supersede" ? "Beta" : "Alpha");
      expect(chatAction).not.toHaveBeenCalled();
      expect(notify.mock.calls).toEqual(failure === "reject" ? [["Unavailable.", "error"]] : []);
      expect(documentsOf(await visit(other))).toEqual({ labels: ["kept.md"], selected: null });
    },
  );

  it("A4 clears only departing tasks on both legs of a campaign round trip", async () => {
    const { visit, target, other, choose, show } = linkedCampaigns(role);
    const file = async (campaignId: string, path: string) => {
      call(cardList(await show()), "onItem", { kind: "file", campaignId, path });
    };
    await visit(target);
    await file("w", "first.md");
    await choose("alpha");
    await file("w", "second.md");
    expect(documentsOf(await choose("beta"))).toEqual({
      labels: ["first.md", "Alpha", "second.md", "Beta"],
      selected: "Beta",
    });
    await visit(other);
    await file("b", "b.md");
    expect(documentsOf(await choose("other", "b"))).toEqual({
      labels: ["b.md", "Other"],
      selected: "Other",
    });
    const back = await visit(target);
    expect(documentsOf(back)).toEqual({ labels: ["first.md", "second.md"], selected: null });
    await choose("alpha");
    await file("w", "first.md");
    expect(documentsOf(await visit(other))).toEqual({ labels: ["b.md"], selected: null });
    expect(documentsOf(await visit(target))).toEqual({
      labels: ["first.md", "second.md"],
      selected: null,
    });
  });

  it("A1 opens and refreshes a linked chat without selecting a task", async () => {
    const { show, visit, target, owner, app } = linkedCampaigns(role);
    await show();
    const parts = await visit(target);
    expect(parts.activeTarget).toEqual({
      key: role === "Work Owner" ? "campaign:owner" : "campaign:s",
      section: "campaigns",
    });
    const views = cardList(parts).props.views as ReturnType<typeof campaignViews>;
    expect(views[0]?.summary.tasks.map(({ task }) => task.owner)).toEqual(Array(4).fill(owner));
    expect(documentsOf(parts)).toEqual({ labels: [], selected: null });
    app.changed();
    await show();
    expect(documentsOf(await visit(target))).toEqual({ labels: [], selected: null });
  });

  it("A2 reuses Alpha from Home and closes only the chosen task", async () => {
    const { visit, target, choose, show, owner } = linkedCampaigns(role);
    await visit(target);
    expect(documentsOf(await choose("alpha"))).toEqual({ labels: ["Alpha"], selected: "Alpha" });
    await visit(target);
    const alpha = await choose("alpha", "w", true);
    expect(documentsOf(alpha)).toEqual({ labels: ["Alpha"], selected: "Alpha" });
    expect(viewed(alpha).props.saved).toMatchObject({ task: { id: "alpha", owner } });
    const beta = await choose("beta");
    beta.documents?.act({ type: "close", id: -1 });
    expect(documentsOf(await show())).toEqual({ labels: ["Beta"], selected: "Beta" });
    beta.documents?.act({ type: "close", id: -2 });
    expect(documentsOf(await visit(target))).toEqual({ labels: [], selected: null });
    expect(documentsOf(await choose("alpha"))).toEqual({ labels: ["Alpha"], selected: "Alpha" });
  });

  it("A3 keeps reordered tasks inactive across owner, side and worker chats", async () => {
    const { visit, target, choose, app, side } = linkedCampaigns(role);
    await visit(target);
    await choose("alpha");
    const beta = await choose("beta");
    beta.documents?.act({ type: "move", id: -2, to: 0 });
    for (const chat of [app.owner, side, app.owner]) {
      expect(documentsOf(await visit(chat))).toEqual({ labels: ["Beta", "Alpha"], selected: null });
    }
    expect(documentsOf(await visit(app.owner, "sub"))).toEqual({
      labels: ["Beta", "Alpha"],
      selected: null,
    });
    const again = await choose("beta");
    expect(documentsOf(again)).toEqual({ labels: ["Beta", "Alpha"], selected: "Beta" });
    expect(cardList(again).props.selected).toEqual({
      kind: "task",
      campaignId: "w",
      taskId: "beta",
    });
  });
});

describe("campaigns on the Chats page", () => {
  it("creates one, then sends the request to its Work Owner once", async () => {
    const { show, calls, chatAction, navigation } = page([], { shownOwner: false });
    (await show()).create();
    await settle();
    const dialog = (await show()).dialog as Node;
    expect(dialog.props.initialProject).toBe("stored");
    expect(dialog.props.defaults).toEqual({ autonomy: "merge", dailyMinutes: 60 });
    await call(dialog, "onCreate", "w", "stored", "Export orders\nas CSV", LIMITS);
    expect(calls("create")).toEqual([
      {
        projectId: "stored",
        databaseEpoch: 3,
        id: "w",
        title: "Export orders",
        request: "Export orders\nas CSV",
        limits: LIMITS,
      },
    ]);
    expect(chatAction.mock.calls.map(([request]) => request)).toEqual([
      { type: "new", projectId: "live", campaign: { id: "w" } },
      { type: "open", projectId: "live", id: "chat" },
      { type: "send", id: "chat", text: "Export orders\nas CSV" },
    ]);
    expect(navigation.chatAction).toHaveBeenCalledOnce();
    call(dialog, "onClose");
    expect((await show()).dialog).toBeNull();
  });

  it("loads the project first when no window has it open", async () => {
    const { show, openProject, chatAction } = page([summary()], {
      shownOwner: false,
      loaded: false,
    });
    // Main Chat starts the Work Owner's chat, loading the project first.
    expect(openProject).not.toHaveBeenCalled();
    call(cardList(await show()), "onOwner", "w");
    await settle();
    expect(openProject).toHaveBeenCalledWith("/shop", 3);
    expect(chatAction).toHaveBeenCalledWith(
      expect.objectContaining({ type: "new", projectId: "loaded-now" }),
    );
  });

  it("offers to send an answer again when it did not reach the Work Owner", async () => {
    const question = { id: "q", question: "Right?", path: "a.md", digest: "d1", askedAt: "" };
    const { show, calls, chatAction } = page([summary({ questions: [question] } as never)]);
    chatAction.mockRejectedValueOnce(new Error("No provider"));
    const cards = all((await show()).questions).find((each) => each.props.onAnswer) as Node;
    await call(cards, "onAnswer", question, "approve", "");
    const after = (await show()).questions;
    expect(notices(after)).toEqual(["No provider."]);
    const retry = all(after).find((each) => each.props.action)?.props.action as {
      onClick(): void;
    };
    retry.onClick();
    await settle();
    expect(calls("answer")).toHaveLength(1);
    expect(chatAction).toHaveBeenLastCalledWith({
      type: "send",
      id: "chat",
      text: "Approved: a.md",
    });
    expect(notices((await show()).questions)).toEqual([]);
  });

  it("does what the person confirms, tells the Work Owner, and shows the pull request", async () => {
    const action = {
      ...{ id: "a", kind: "merge", title: "Merge pull request 412", about: "Add refunds" },
      ...{ commit: "1".repeat(40), url: "https://github.com/acme/shop/pull/412", askedAt: "" },
    };
    const pull = {
      ...{ repository: "acme/shop", number: 412, title: "Add refunds", branch: "code60/a" },
      ...{ base: "main", head: "1".repeat(40), state: "merged", review: "none", updatedAt: "" },
      ...{ openedOutside: false, mergedOutside: true },
      checks: { state: "success", total: 3, failed: 0, pending: 0 },
    };
    const { show, calls, chatAction } = page([
      summary({ confirmations: [action], pullRequests: [pull] } as never),
    ]);
    const cards = all((await show()).questions).find((each) => each.props.onConfirm) as Node;
    expect(calls("refresh")).toHaveLength(1);
    await call(cards, "onConfirm", action, true);
    expect(calls("confirm")).toEqual([
      { projectId: "stored", databaseEpoch: 3, id: "w", actionId: "a", confirmed: true },
    ]);
    expect(chatAction).toHaveBeenLastCalledWith({
      type: "send",
      id: "chat",
      text: "Confirmed: Merge pull request 412",
    });
    call(cardList(await show()), "onItem", { kind: "pull", campaignId: "w", number: 412 });
    const panel = viewed(await show());
    expect(panel.type).toBe(PullView);
    const html = renderToStaticMarkup(panel as never);
    expect(html).toContain("Merged without an independent review");
    expect(html).toContain("Merged outside Code60");
    expect(html).toContain("3 passed");
  });

  it("opens a task, saves it with its version, and opens a file from it", async () => {
    const { show, calls } = page([summary()]);
    call(cardList(await show()), "onItem", { kind: "task", campaignId: "w", taskId: "t" });
    const panel = viewed(await show());
    expect(panel.type).toBe(TaskView);
    await call(panel, "onSave", { title: "New" }, task("1"));
    expect(calls("saveTask")).toEqual([
      {
        projectId: "stored",
        databaseEpoch: 3,
        id: "w",
        taskId: "t",
        expected: "1",
        changes: { title: "New" },
      },
    ]);
    call(panel, "onFile", "a.md");
    // The file opens as a tab next to the task's.
    const { documents } = await show();
    expect(documents?.tabs.map(({ id, label }) => [id, label])).toEqual([
      [-1, task("1").task.title],
      [-2, "a.md"],
    ]);
    expect(documents?.active).toBe(-2);
    const view = documents?.view as Node;
    expect(view.type).toBe(WorkspaceFileView);
    await call(view, "readFile", "a.md");
    await call(view, "onSave", "a.md", "Text", "d1");
    expect(calls("readFile")).toHaveLength(1);
    expect(calls("writeFile")).toEqual([
      expect.objectContaining({ path: "a.md", text: "Text", expected: "d1" }),
    ]);
    // Leaving the file keeps its tab; closing the tab removes it.
    documents?.act({ type: "leave" });
    const left = (await show()).documents;
    expect(left?.active).toBeNull();
    expect(left?.view).toBeNull();
    expect(left?.tabs).toHaveLength(2);
    left?.act({ type: "close", id: -2 });
    expect((await show()).documents?.tabs).toHaveLength(1);
  });

  it("turns the form of a new task into that task's tab", async () => {
    const { show, calls } = page([summary()]);
    call(cardList(await show()), "onItem", { kind: "new-task", campaignId: "w" });
    const form = await show();
    expect(form.documents?.tabs.map(({ label }) => label)).toEqual(["Add task"]);
    (viewed(form).props.kept as ReturnType<typeof keeper>).set("typed");
    await call(viewed(form), "onSave", { title: "New" }, undefined);
    expect(calls("saveTask")).toEqual([
      { projectId: "stored", databaseEpoch: 3, id: "w", changes: { title: "New" } },
    ]);
    const saved = await show();
    expect(cardList(saved).props.selected).toEqual({
      kind: "task",
      campaignId: "w",
      taskId: "t",
    });
    expect(saved.documents?.tabs.map(({ id }) => id)).toEqual([-1]);
    // The next new task starts empty.
    call(cardList(saved), "onItem", { kind: "new-task", campaignId: "w" });
    const next = viewed(await show());
    expect((next.props.kept as ReturnType<typeof keeper>).get()).toBeUndefined();
  });

  it("shows the chat again when the same Work Owner reopens, and keeps the tab", async () => {
    const { show, app } = page([summary()]);
    call(cardList(await show()), "onItem", { kind: "task", campaignId: "w", taskId: "t" });
    expect((await show()).documents?.active).toBe(-1);
    // The Work Owner's row, an alert or Relay: the very chat under the task.
    await app.open({ kind: "conversation", id: "owner" });
    const parts = await show();
    expect(parts.documents?.active).toBeNull();
    expect(parts.documents?.tabs).toHaveLength(1);
  });

  it("brings up the campaign's chat for an item opened from another one", async () => {
    const relay = { id: "relay", kind: "relay", run: { id: "relay", status: "idle", pending: [] } };
    const { show, app, navigation } = page([summary()], { chat: relay });
    call(cardList(await show()), "onItem", { kind: "task", campaignId: "w", taskId: "t" });
    await settle();
    expect(navigation.open).toHaveBeenCalledWith({ kind: "conversation", id: "owner" });
    app.show(app.owner);
    expect(viewed(await show()).type).toBe(TaskView);
  });

  it("renames and archives, and offers no Reopen: Settings, Archive restores", async () => {
    const { show, calls } = page([summary(), summary({ id: "other", title: "Other" })]);
    call(cardList(await show()), "onItem", { kind: "home", campaignId: "other" });
    const actions = viewed(await show()).props.settings as CampaignSettingsActions;
    await actions.onRename("Export");
    await actions.onLimits(LIMITS, true);
    await actions.onArchive();
    expect(calls("setLimits")).toEqual([
      { projectId: "stored", databaseEpoch: 3, id: "other", limits: LIMITS, asDefault: true },
    ]);
    expect(cardList(await show()).props).not.toHaveProperty("onReopen");
    expect(calls("rename")).toEqual([expect.objectContaining({ id: "other", title: "Export" })]);
    expect(calls("archive")).toEqual([expect.objectContaining({ id: "other", archived: true })]);
  });

  it("keeps showing the last list, with the reason, when reading it fails", async () => {
    const { show, pluginCall } = page([summary()]);
    call(cardList(await show()), "onItem", { kind: "home", campaignId: "w" });
    const settings = viewed(await show()).props.settings as CampaignSettingsActions;
    pluginCall.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("Disconnected"));
    await settings.onRename("X");
    const props = cardList(await show()).props;
    expect(props.error).toBe("Disconnected.");
    expect(props.views).toHaveLength(1);
  });
});

describe("Campaign Home", () => {
  const rowOf = (parts: { list(query: string): unknown }) => cardList(parts).props.selected;
  /** The Sidecar copy belongs to the conversation. */
  const homeOf = (parts: { sidecarHome: unknown }) =>
    (parts.sidecarHome as { node: Node } | undefined)?.node as Node;
  const viewOf = (parts: { sidecarHome: unknown }) =>
    homeOf(parts)?.props.view as { agents: unknown[]; waiting: number };

  it("opens a standalone Home without loading a project or starting a manager chat", async () => {
    const { show, navigation, chatAction, openProject } = page(
      [summary(), summary({ id: "other", title: "Other" })],
      { shownOwner: false, loaded: false },
    );
    const home = { kind: "home", campaignId: "w" };
    call(cardList(await show()), "onItem", home);
    call(cardList(await show()), "onItem", home);
    const parts = await show();
    expect(parts.documents?.tabs).toEqual([
      { id: -1, icon: "home", label: "Campaign Home", title: "Orders" },
    ]);
    expect(viewed(parts).type).toBe(CampaignHome);
    expect(viewed(parts).props.settings).toBeDefined();
    expect(rowOf(parts)).toEqual(home);
    expect(parts.sidecarHome).toBe("none");
    call(cardList(parts), "onItem", { kind: "home", campaignId: "other" });
    const other = await show();
    expect(other.documents?.tabs[0]?.title).toBe("Other");
    expect(rowOf(other)).toEqual({ kind: "home", campaignId: "other" });
    other.documents?.act({ type: "close", id: -1 });
    expect((await show()).documents).toBeUndefined();
    expect(navigation.open).not.toHaveBeenCalled();
    expect(navigation.chatAction).not.toHaveBeenCalled();
    expect(openProject).not.toHaveBeenCalled();
    expect(chatAction).not.toHaveBeenCalled();
  });

  it("keeps the Sidecar Home when Main Chat opens the Work Owner again", async () => {
    const { show, navigation } = page([summary()], {
      chat: { id: "other", kind: "project", run: { id: "other-run", status: "idle", pending: [] } },
    });
    call(cardList(await show()), "onOwner", "w");
    await settle();
    expect(navigation.open).toHaveBeenCalledWith({ kind: "conversation", id: "owner" });
    harness().unmount();
    const onShow = page([summary()]);
    const parts = await onShow.show();
    expect(rowOf(parts)).toEqual({ kind: "agent", campaignId: "w", runId: "owner" });
    expect(part(parts, CampaignHeader).props).not.toHaveProperty("onRename");
    expect(homeOf(parts).props.settings).toBeUndefined();
    // No subagent of its own is at work, so it monitors none.
    expect(viewOf(parts).agents).toEqual([
      { id: "owner", label: "Work Owner", state: "idle", monitoring: 0 },
    ]);
    call(cardList(parts), "onOwner", "w");
    await settle();
    expect(onShow.navigation.open).toHaveBeenCalledWith({ kind: "conversation", id: "owner" });
  });

  it("starts the Work Owner of a campaign that has no chat yet, from Main Chat", async () => {
    const { show, navigation, chatAction } = page([summary()], { shownOwner: false });
    navigation.open.mockResolvedValue(false);
    call(cardList(await show()), "onOwner", "w");
    await vi.waitFor(() =>
      expect(navigation.chatAction).toHaveBeenCalledWith({
        type: "new",
        projectId: "live",
        campaign: { id: "w" },
      }),
    );
    expect(chatAction.mock.calls.map(([request]) => request.type)).toEqual(["new", "open"]);
  });

  it("opens a task or a pull request from the Sidecar tab as a tab over the chat", async () => {
    const pulls = [{ repository: "acme/shop", number: 7, title: "Change", state: "open" }];
    const { show, navigation } = page([
      summary({ pullRequests: pulls } as unknown as Partial<CampaignSummary>),
    ]);
    call(homeOf(await show()), "onItem", { kind: "task", campaignId: "w", taskId: "t" });
    const withTask = await show();
    expect(viewed(withTask).type).toBe(TaskView);
    expect(rowOf(withTask)).toEqual({ kind: "task", campaignId: "w", taskId: "t" });
    call(homeOf(withTask), "onItem", { kind: "pull", campaignId: "w", number: 7 });
    const withPull = await show();
    expect(viewed(withPull).type).toBe(PullView);
    expect(withPull.documents?.tabs).toHaveLength(2);
    expect(navigation.open).not.toHaveBeenCalled();
  });

  it("toggles Open and Closed pull request groups and opens each pull request", async () => {
    const onItem = vi.fn();
    const bothPulls = [
      { repository: "acme/shop", number: 7, title: "Open change", state: "open", updatedAt: "" },
      {
        repository: "acme/shop",
        number: 8,
        title: "Merged change",
        state: "merged",
        updatedAt: "",
      },
    ];
    const renderHome = () =>
      shown(() =>
        CampaignHome({
          view: {
            summary: summary({ pullRequests: bothPulls } as unknown as Partial<CampaignSummary>),
            owner: undefined,
            agents: [],
            assistants: [],
            sideChats: [],
            waiting: 0,
            held: false,
          },
          onOwner: vi.fn(),
          onAgent: vi.fn(),
          onAssistant: vi.fn(),
          onItem,
        }),
      );
    const pullGroups = (node: unknown) =>
      all(node).filter(
        (each) =>
          typeof each.props.onToggle === "function" && typeof each.props.onOpen === "function",
      );
    const initial = pullGroups(await renderHome());
    expect(initial.map((each) => [each.props.title, each.props.open])).toEqual([
      ["Open", true],
      ["Closed", false],
    ]);
    call(initial[0] as Node, "onToggle", false);
    call(initial[1] as Node, "onToggle", true);
    const toggled = pullGroups(await renderHome());
    expect(toggled.map((each) => [each.props.title, each.props.open])).toEqual([
      ["Open", false],
      ["Closed", true],
    ]);
    call(toggled[0] as Node, "onOpen", 7);
    call(toggled[1] as Node, "onOpen", 8);
    expect(onItem.mock.calls).toEqual([
      [{ kind: "pull", campaignId: "w", number: 7 }],
      [{ kind: "pull", campaignId: "w", number: 8 }],
    ]);
  });

  it("shows what waits on the person", async () => {
    const question = { id: "q", question: "Right?", askedAt: "" };
    const { show } = page([
      summary({ questions: [question] } as unknown as Partial<CampaignSummary>),
    ]);
    const parts = await show();
    const waiting = homeOf(parts)?.props.questions;
    const cards = all(waiting).filter((each) => each.type === QuestionCard);
    expect(cards.map((each) => each.props.question)).toEqual([question]);
    // Each card says what kind of decision it is and who asked.
    expect(
      waitingItems(waiting).map(({ id, kind, asker, title }) => ({ id, kind, asker, title })),
    ).toEqual([{ id: "q", kind: "question", asker: "Work Owner", title: "Right?" }]);
    expect(viewOf(parts).waiting).toBe(1);
  });

  it("opens a file from the sidebar as a tab over the chat", async () => {
    const { show } = page([summary()]);
    call(cardList(await show()), "onItem", { kind: "file", campaignId: "w", path: "a.md" });
    const parts = await show();
    const view = parts.documents?.view as Node;
    expect(view.type).toBe(WorkspaceFileView);
    expect(cardList(parts).props.selected).toEqual({
      kind: "file",
      campaignId: "w",
      path: "a.md",
    });
  });
});

describe("Campaign Home in the Sidecar", () => {
  type Parts = { sidecarHome: unknown };
  const tabOf = (parts: Parts) =>
    parts.sidecarHome as { campaign: string; archived: boolean; node: Node };
  const other = {
    id: "other",
    kind: "project",
    run: { id: "other-run", status: "idle", pending: [] },
  };
  const agent = { id: "bugs", name: "Bug Tracker", revision: 1, archived: false, campaign: "w" };
  const worker = { record: { id: "sub", agent: "codex", status: "running" } };

  it("is the shown chat's own campaign with what Home shows, while the chat stays on show", async () => {
    const question = { id: "q", question: "Right?", askedAt: "" };
    const { show, navigation } = page([
      summary({ questions: [question] } as unknown as Partial<CampaignSummary>),
    ]);
    const parts = await show();
    // The Main Tab Area still shows the chat; Home is beside it.
    const tab = tabOf(parts);
    expect(tab).toMatchObject({ campaign: "w", archived: false });
    expect(tab.node.type).toBe(CampaignHome);
    expect(tab.node.props.view).toMatchObject({ summary: { id: "w", title: "Orders" } });
    expect(all(tab.node.props.rules).some((each) => each.type === CampaignRulesCard)).toBe(true);
    const cards = all(tab.node.props.questions).filter((each) => each.type === QuestionCard);
    expect(cards.map((each) => each.props.question)).toEqual([question]);
    // Its rows open in the Main Tab Area what they open from Home.
    call(tab.node, "onItem", { kind: "task", campaignId: "w", taskId: "t" });
    expect(viewed(await show()).type).toBe(TaskView);
    call(tab.node, "onAgent", "sub");
    expect(navigation.open).toHaveBeenLastCalledWith({ kind: "conversation", id: "sub" });
    call(tab.node, "onAssistant", "bugs");
    expect(navigation.open).toHaveBeenLastCalledWith({ kind: "custom-agent", id: "bugs" });
    call(tab.node, "onOwner");
    await settle();
    expect(navigation.open).toHaveBeenLastCalledWith({ kind: "conversation", id: "owner" });
  });

  it("routes Campaign Home agent clicks to the single-agent chat modal while sidebar rows still navigate", async () => {
    const onHomeAgent = vi.fn();
    const { show, navigation } = page([summary()], {
      customAgents: [agent],
      runs: [worker],
      onHomeAgent,
    });
    const parts = await show();
    const tab = tabOf(parts);
    call(tab.node, "onOwner");
    call(tab.node, "onAgent", "sub");
    call(tab.node, "onAssistant", "bugs");
    expect(onHomeAgent.mock.calls).toEqual([
      [{ kind: "owner", campaignId: "w" }],
      [{ kind: "agent", campaignId: "w", runId: "sub", label: "codex / sub" }],
      [{ kind: "assistant", campaignId: "w", assistantId: "bugs", label: "Bug Tracker" }],
    ]);
    expect(navigation.open).not.toHaveBeenCalled();
    // Sidebar clicks still navigate the main workspace.
    call(cardList(parts), "onAgent", "sub");
    expect(navigation.open).toHaveBeenCalledWith({ kind: "conversation", id: "sub" });
  });

  it("answers a waiting question as Home does", async () => {
    const question = { id: "q", question: "Right?", askedAt: "" };
    const { show, calls, chatAction } = page([
      summary({ questions: [question] } as unknown as Partial<CampaignSummary>),
    ]);
    const [card] = all(tabOf(await show()).node.props.questions).filter(
      (each) => each.type === QuestionCard,
    );
    await call(card as Node, "onAnswer", question, "approve", "");
    expect(calls("answer")).toEqual([
      { projectId: "stored", databaseEpoch: 3, id: "w", questionId: "q", answer: "approve" },
    ]);
    expect(chatAction).toHaveBeenCalledWith({ type: "send", id: "chat", text: "Approved: a.md" });
  });

  it("is there in an assistant's chat and in a subagent's chat of the campaign", async () => {
    const assistant = page([summary()], {
      customAgents: [agent],
      chat: { id: "a", kind: "relay", conversationId: "c", customAgentId: "bugs" },
    });
    expect(tabOf(await assistant.show())).toMatchObject({ campaign: "w", archived: false });
    harness().unmount();
    const subagent = page([summary()], { runs: [worker], workerId: "sub" });
    const tab = tabOf(await subagent.show());
    expect(tab).toMatchObject({ campaign: "w", archived: false });
    expect(tab.node.type).toBe(CampaignHome);
  });

  it("reads a question's file from the tab's own campaign, for a retired subagent's chat", async () => {
    // Only the retired entry places this chat in the campaign: Home lists no agent for it.
    const question = { id: "q", question: "Right?", path: "a.md", askedAt: "" };
    const { show, calls } = page(
      [summary({ questions: [question] } as unknown as Partial<CampaignSummary>)],
      { runs: [worker], workerId: "sub", retired: ["sub"] },
    );
    const [card] = all(tabOf(await show()).node.props.questions).filter(
      (each) => each.type === QuestionCard,
    );
    await call(card as Node, "readFile", "a.md");
    expect(calls("readFile")).toEqual([
      { projectId: "stored", databaseEpoch: 3, id: "w", path: "a.md" },
    ]);
  });

  it("is there for a subagent the Work Owner's chat keeps as retired after a restart", async () => {
    // Code60's host counts such a subagent as the campaign's and offers it the tool, so the page
    // must too: no task links it, and the restarted chat no longer lists it as a worker.
    const { show } = page([summary()], { runs: [worker], workerId: "sub", retired: ["sub"] });
    const tab = tabOf(await show());
    expect(tab).toMatchObject({ campaign: "w", archived: false });
    expect(tab.node.type).toBe(CampaignHome);
    // Home itself lists what it listed before: the retired subagent is not added to its agents.
    const view = tab.node.props.view as { agents: { id: string }[] };
    expect(view.agents.map(({ id }) => id)).toEqual(["owner"]);
    // Another chat's retired subagent belongs to no campaign.
    harness().unmount();
    const stray = page([summary()], {
      chat: { ...other, retiredWorkers: ["sub"] },
      shownOwner: false,
      runs: [worker],
      workerId: "sub",
    });
    expect((await stray.show()).sidecarHome).toBe("none");
  });

  it("is none for a subagent of a chat of no campaign, though a campaign's task names it", async () => {
    // Code60's host refuses such a subagent the tool, so the page must not offer the tab.
    const linked = { ...task("1"), task: { ...task("1").task, agents: [{ id: "sub" }] } };
    const plain = { ...other, workers: ["sub"] };
    const { show } = page([summary({ tasks: [linked] } as never)], {
      chat: plain,
      chats: [plain],
      runs: [worker],
      retired: ["sub"],
      workerId: "sub",
    });
    // The Work Owner's chat keeps it as retired, but the chat that lists it now decides.
    expect((await show()).sidecarHome).toBe("none");
  });

  it("is none for a chat that belongs to no campaign, and unknown until campaigns are read", async () => {
    const { show } = page([summary()], { chat: other });
    expect((await show()).sidecarHome).toBe("none");
    // A subagent of a chat outside the campaign belongs to none either.
    harness().unmount();
    const stray = page([summary()], {
      shownOwner: false,
      chat: other,
      runs: [{ record: { id: "elsewhere", agent: "codex", status: "running" } }],
      workerId: "elsewhere",
    });
    expect((await stray.show()).sidecarHome).toBe("none");
    // A subagent whose run the page has not been told of yet is not called one of no campaign.
    harness().unmount();
    const early = page([summary()], { chat: other, workerId: "not-listed-yet" });
    expect((await early.show()).sidecarHome).toBe("unknown");
    harness().unmount();
    const empty = page([], { chat: other });
    empty.pluginCall.mockImplementation(() => new Promise(() => {}));
    expect((await empty.show()).sidecarHome).toBe("unknown");
  });

  it("says it is loading until the campaigns are read, and why when the read failed", async () => {
    const loading = page([summary()]);
    loading.pluginCall.mockImplementation(() => new Promise(() => {}));
    const waiting = await loading.show();
    expect(waiting.sidecarHome).toBe("unknown");
    expect(renderToStaticMarkup(waiting.sidecarHomeStatus as never)).toBe(
      '<p class="files-status" role="status">Loading campaign…</p>',
    );
    harness().unmount();
    const failed = page([summary()]);
    failed.pluginCall.mockRejectedValue(new Error("Disconnected"));
    const after = await failed.show();
    expect(after.sidecarHome).toBe("unknown");
    // The reason, as the Campaigns list gives it.
    expect(notices(after.sidecarHomeStatus)).toEqual(["Disconnected."]);
    expect(renderToStaticMarkup(after.sidecarHomeStatus as never)).not.toContain("Loading");
    // Once the campaign is known, or the chat is known to belong to none, there is no status.
    harness().unmount();
    expect((await page([summary()]).show()).sidecarHomeStatus).toBeNull();
    harness().unmount();
    expect((await page([summary()], { chat: other }).show()).sidecarHomeStatus).toBeNull();
  });

  it("follows the campaign as its tasks and pull requests change, without being opened again", async () => {
    const list = [summary()];
    const { show, app } = page(list);
    const shownView = async () =>
      tabOf(await show()).node.props.view as { summary: CampaignSummary };
    expect((await shownView()).summary.tasks).toHaveLength(1);
    list[0] = summary({
      tasks: [task("1"), { ...task("2", "Ship"), task: { ...task("2", "Ship").task, id: "t2" } }],
      pullRequests: [{ repository: "acme/shop", number: 7, title: "Ship", state: "open" }],
    } as unknown as Partial<CampaignSummary>);
    app.changed();
    const view = await shownView();
    expect(view.summary.tasks.map(({ task }) => task.title)).toEqual(["Write", "Ship"]);
    expect(view.summary.pullRequests.map(({ number }) => number)).toEqual([7]);
  });

  it("says the campaign is archived in place of its Home", async () => {
    const list = [summary()];
    const { show, app } = page(list);
    expect(tabOf(await show()).archived).toBe(false);
    list[0] = summary({ archived: true });
    app.changed();
    const tab = tabOf(await show());
    expect(tab.archived).toBe(true);
    expect(all(tab.node).some((each) => each.type === CampaignHome)).toBe(false);
    expect(renderToStaticMarkup(tab.node as never)).toContain("This campaign is archived.");
  });
});

describe("coming back to a campaign", () => {
  it("says the person is there while they use the page, not while it is left open", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    try {
      const { show, calls } = page([summary()]);
      await show();
      const use = () => window.dispatchEvent(new Event("pointermove"));
      expect(calls("visit")).toEqual([{ projectId: "stored", databaseEpoch: 3, id: "w" }]);
      vi.setSystemTime(30_000);
      use();
      expect(calls("visit")).toHaveLength(1);
      vi.setSystemTime(9 * 3_600_000);
      expect(calls("visit")).toHaveLength(1);
      use();
      expect(calls("visit")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the last brief with its date, closed only for that one", async () => {
    const list = [summary({ brief: { text: "All **quiet**.", at: "2026-12-21T09:05:00.000Z" } })];
    const { show, calls } = page(list);
    const brief = part(await show(), CampaignBrief);
    const html = renderToStaticMarkup(brief as never);
    expect(html).toContain("Brief from Dec 21");
    expect(html).toContain("<strong>quiet</strong>");
    expect(html).not.toContain("Writing a brief");
    expect(brief.props.open).toBe(true);
    call(brief, "onToggle", false);
    expect(part(await show(), CampaignBrief).props.open).toBe(false);
    call(brief, "onToggle", true);
    expect(part(await show(), CampaignBrief).props.open).toBe(true);
    call(part(await show(), CampaignHeader), "onCatchUp");
    await settle();
    expect(calls("brief")).toEqual([{ projectId: "stored", databaseEpoch: 3, id: "w" }]);
  });

  it("says that a brief is being written, and shows nothing before there is one", () => {
    const show = (briefing: CampaignSummary["briefing"]) =>
      renderToStaticMarkup(
        <CampaignBrief
          brief={undefined}
          briefing={briefing}
          open
          onToggle={vi.fn()}
          openLink={vi.fn()}
        />,
      );
    expect(show("writing")).toContain("Writing a brief");
    // Its words carry the spotlight; no wheel stands beside them.
    expect(show("writing")).toContain('<span data-spotlight="own">Writing a brief</span>');
    expect(show("writing")).not.toContain("wheel-spinner");
    expect(show("waiting")).not.toContain("data-spotlight");
    expect(show("waiting")).toContain("starts when the Work Owner finishes");
    expect(show("waiting")).not.toContain("Writing a brief");
    expect(show(null)).toBe("");
  });
});

describe("a campaign's assistants", () => {
  const agent = { id: "bugs", name: "Bug Tracker", revision: 1, archived: false, campaign: "w" };

  it("opens one from its row and adds one, leaving Edit and Archive to its chat's header", async () => {
    const assistants = { pending: false, create: vi.fn(), createIn: vi.fn(), run: vi.fn() };
    const { show, navigation } = page([summary()], { assistants, customAgents: [agent] });
    call(cardList(await show()), "onAssistant", "bugs");
    expect(navigation.open).toHaveBeenCalledWith({ kind: "custom-agent", id: "bugs" });
    call(cardList(await show()), "onNewAssistant", "w");
    const [campaign, created] = assistants.createIn.mock.calls[0] as [string, Fn];
    expect(campaign).toBe("w");
    created({ id: "new" });
    expect(navigation.open).toHaveBeenLastCalledWith({ kind: "custom-agent", id: "new" });
    const props = cardList(await show()).props;
    for (const name of ["onEditAssistant", "onArchiveAssistant", "onRestoreAssistant"])
      expect(props).not.toHaveProperty(name);
    expect(assistants.run).not.toHaveBeenCalled();
  });

  it("names the shown assistant above its chat, with Edit and Archive", async () => {
    const assistants = { pending: false, create: vi.fn(), createIn: vi.fn(), run: vi.fn() };
    const { show } = page([summary()], {
      assistants,
      customAgents: [agent],
      chat: { id: "chat-2", kind: "relay", customAgentId: "bugs" },
    });
    await show();
    await settle();
    const parts = await show();
    expect(cardList(parts).props.selected).toEqual({
      kind: "assistant",
      campaignId: "w",
      assistantId: "bugs",
    });
    const header = part(parts, AssistantHeader);
    expect((header as unknown as { key: unknown }).key).toBeNull();
    const heading = (AssistantHeader as unknown as Fn)(header.props);
    for (const id of ["edit", "pause", "archive", "delete"]) action(heading, id);
    expect(assistants.run.mock.calls).toEqual([
      ["Edit", agent],
      ["Pause", agent],
      ["Archive", agent],
      ["Delete", agent],
    ]);
    // A paused one offers Resume where Pause was.
    const paused = (AssistantHeader as unknown as Fn)({ ...header.props, paused: true });
    action(paused, "resume");
    expect(assistants.run.mock.calls.at(-1)).toEqual(["Resume", agent]);
  });

  it("asks for a goal with a new one, and says when its check-ins were not set", async () => {
    const customAgent = vi.fn(async () => ({ agent, problem: "No schedules." }));
    const onCreated = vi.fn();
    const onProblem = vi.fn();
    const onClose = vi.fn();
    const show = () =>
      shown(() =>
        AgentEditor({
          agent: { campaign: "w", onCreated },
          api: { customAgent } as unknown as ApplicationClient,
          onProblem,
          onClose,
        }),
      );
    const goal = async () => {
      const drawn = all(await show()).find((each) => each.type === GoalFields) as Node;
      return (GoalFields as unknown as Fn)(drawn.props);
    };
    const input = async (tag: string) =>
      all(await show()).find((each) => String(each.props.id ?? "").endsWith(tag)) as Node;
    call(await input("-name"), "onChange", { target: { value: "Bug Tracker" } });
    call(await input("-instructions"), "onChange", { target: { value: "Watch the issues." } });
    expect(button(await show(), "Add").props.disabled).toBe(true);
    type(await goal(), "Goal", "No bug report waits a day");
    type(await goal(), "Check-ins", "1440");
    call(
      field(await goal(), "Skip when nothing in the campaign or its project changed"),
      "onChange",
      { target: { checked: false } },
    );
    const first = "Check in as soon as the assistant is added";
    expect(field(await goal(), first).props.checked).toBe(true);
    call(field(await goal(), first), "onChange", { target: { checked: false } });
    expect(field(await goal(), first).props.checked).toBe(false);
    call(field(await goal(), first), "onChange", { target: { checked: true } });
    expect(button(await show(), "Add").props.disabled).toBe(false);
    submit(await show());
    await settle();
    expect(customAgent).toHaveBeenCalledWith({
      type: "create",
      name: "Bug Tracker",
      instructions: "Watch the issues.",
      campaign: "w",
      goal: {
        statement: "No bug report waits a day",
        everyMinutes: 1_440,
        onlyIfChanged: false,
        runNow: true,
      },
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onProblem).toHaveBeenCalledWith("No schedules.");
    expect(onCreated).toHaveBeenCalledWith(agent);
  });

  it("chooses a provider and model, and keeps them when an edit changes only the name", async () => {
    const providers = {
      primary: "claude",
      enabled: ["claude", "codex"],
      providers: [
        { id: "claude", name: "Claude", logo: "", guidance: "" },
        { id: "codex", name: "Codex", logo: "", guidance: "" },
      ],
    };
    const edited = { ...agent, instructions: "Track bugs.", model: "gpt-5" };
    const customAgent = vi.fn(async () => ({ agent: edited }));
    const show = (provider?: string) =>
      shown(() =>
        AgentEditor({
          agent: edited,
          provider,
          providers,
          api: { customAgent } as unknown as ApplicationClient,
          onClose: vi.fn(),
        }),
      );
    const editor = await show("codex");
    const choices = all(field(editor, "Provider")).filter((each) => each.type === "option");
    expect(choices.map(words)).toEqual(["Primary (Claude)", "Codex"]);
    expect(field(editor, "Provider").props.value).toBe("codex");
    expect(field(editor, "Model").props.value).toBe("gpt-5");
    expect(button(editor, "Save").props.disabled).toBe(true);
    type(await show("codex"), "Model", "gpt-5.5 ");
    expect(button(await show("codex"), "Save").props.disabled).toBe(false);
    type(await show("codex"), "Model", "gpt-5");
    type(await show("codex"), "Provider", "");
    type(await show("codex"), "Provider", "codex");
    call(
      all(await show("codex")).find((each) =>
        String(each.props.id ?? "").endsWith("-name"),
      ) as Node,
      "onChange",
      { target: { value: "Bugs" } },
    );
    submit(await show("codex"));
    await settle();
    expect(customAgent).toHaveBeenLastCalledWith({
      type: "edit",
      id: "bugs",
      revision: 1,
      name: "Bugs",
      instructions: "Track bugs.",
      provider: "codex",
      model: "gpt-5",
    });
  });

  it("keeps a pin to the provider that is primary now when only the name changes", async () => {
    const providers = {
      primary: "claude",
      enabled: ["claude", "codex"],
      providers: [{ id: "claude", name: "Claude", logo: "", guidance: "" }],
    };
    const customAgent = vi.fn(async (_request: Record<string, unknown>) => ({ agent }));
    const edit = async (provider: string | undefined) => {
      harness().unmount();
      const show = () =>
        shown(() =>
          AgentEditor({
            agent: { ...agent, instructions: "x" },
            provider,
            providers,
            api: { customAgent } as unknown as ApplicationClient,
            onClose: vi.fn(),
          }),
        );
      const value = field(await show(), "Provider").props.value;
      call(
        all(await show()).find((each) => String(each.props.id ?? "").endsWith("-name")) as Node,
        "onChange",
        { target: { value: "Renamed" } },
      );
      submit(await show());
      await settle();
      return value;
    };
    // Pinned to Claude, which is primary now: the editor shows Claude and the edit keeps it.
    expect(await edit("claude")).toBe("claude");
    expect(customAgent).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "claude" }));
    // Following the primary: empty, and the edit sends no provider.
    expect(await edit(undefined)).toBe("");
    expect(customAgent.mock.lastCall?.[0]).not.toHaveProperty("provider");
  });

  it("starts an assistant on the primary provider when it has no other, and says when one is gone", async () => {
    const providers = { primary: "claude", enabled: ["claude"], providers: [] };
    const editor = await shown(() =>
      AgentEditor({
        agent: { ...agent, instructions: "x" },
        provider: "gemini",
        providers,
        api: {} as ApplicationClient,
        onClose: vi.fn(),
      }),
    );
    const choices = all(field(editor, "Provider")).filter((each) => each.type === "option");
    expect(choices.map(words)).toEqual(["Primary (claude)", "gemini (not connected)"]);
    const none = await shown(() =>
      AgentEditor({ agent: "new", api: {} as ApplicationClient, onClose: vi.fn() }),
    );
    expect(() => field(none, "Provider")).toThrow("No field Provider");
  });

  it("adds one with no schedule, which needs no goal and sends none", async () => {
    const customAgent = vi.fn(async () => ({ agent }));
    const onCreated = vi.fn();
    const show = () =>
      shown(() =>
        AgentEditor({
          agent: { campaign: "w", onCreated },
          api: { customAgent } as unknown as ApplicationClient,
          onClose: vi.fn(),
        }),
      );
    const goal = async () => {
      const drawn = all(await show()).find((each) => each.type === GoalFields) as Node;
      return (GoalFields as unknown as Fn)(drawn.props);
    };
    const input = async (tag: string) =>
      all(await show()).find((each) => String(each.props.id ?? "").endsWith(tag)) as Node;
    call(await input("-name"), "onChange", { target: { value: "Helper" } });
    call(await input("-instructions"), "onChange", { target: { value: "Answer questions." } });
    const options = all(field(await goal(), "Check-ins")).filter((each) => each.type === "option");
    expect(options.map((each) => words(each))).toContain("No schedule (runs only when messaged)");
    // A goal typed before choosing no schedule is not sent.
    type(await goal(), "Goal", "Something");
    type(await goal(), "Check-ins", "none");
    expect(field(await goal(), "Check-ins").props.value).toBe("none");
    const unscheduled = await goal();
    expect(() => field(unscheduled, "Goal")).toThrow("No field Goal");
    expect(() => field(unscheduled, "Check in as soon as the assistant is added")).toThrow();
    type(await goal(), "Check-ins", "60");
    type(await goal(), "Goal", "");
    expect(button(await show(), "Add").props.disabled).toBe(true);
    type(await goal(), "Check-ins", "none");
    expect(button(await show(), "Add").props.disabled).toBe(false);
    submit(await show());
    await settle();
    expect(customAgent).toHaveBeenCalledWith({
      type: "create",
      name: "Helper",
      instructions: "Answer questions.",
      campaign: "w",
    });
    expect(onCreated).toHaveBeenCalledWith(agent);
  });
});

describe("a campaign's side chats", () => {
  const side = {
    id: "s",
    name: "calm-crane",
    revision: 2,
    archived: false,
    campaign: "w",
    kind: "side",
    agentHandle: { name: "calm-crane", animal: "crane", color: "blue" },
  };
  const manager = () => ({ pending: false, create: vi.fn(), createIn: vi.fn(), run: vi.fn() });

  it("New Side Chat makes one in the campaign with no form, then shows its chat", async () => {
    const customAgent = vi.fn(async () => ({ agent: { ...side, id: "new" } }));
    const assistants = manager();
    const { show, navigation } = page([summary()], {
      assistants,
      customAgent: customAgent as never,
    });
    call(cardList(await show()), "onNewSideChat", "w");
    await settle();
    expect(customAgent.mock.calls).toEqual([[{ type: "create-side", campaign: "w" }]]);
    expect(navigation.open).toHaveBeenLastCalledWith({ kind: "custom-agent", id: "new" });
    expect(assistants.createIn).not.toHaveBeenCalled();
  });

  it("says why when one could not be made, and shows nothing new", async () => {
    const customAgent = vi.fn(async () => {
      throw new Error("This campaign is archived or not available.");
    });
    const { show, navigation, notify } = page([summary()], {
      assistants: manager(),
      customAgent: customAgent as never,
    });
    call(cardList(await show()), "onNewSideChat", "w");
    await settle();
    expect(notify).toHaveBeenCalledWith("This campaign is archived or not available.", "error");
    expect(navigation.open).not.toHaveBeenCalled();
  });

  it("names the shown side chat above its chat with Rename, Archive and Delete only", async () => {
    const assistants = manager();
    const customAgent = vi.fn(async () => ({ agent: { ...side, name: "Login fix" } }));
    const { show } = page([summary()], {
      assistants,
      customAgent: customAgent as never,
      customAgents: [side],
      chat: { id: "chat-s", kind: "relay", customAgentId: "s" },
    });
    await show();
    await settle();
    const parts = await show();
    expect(cardList(parts).props.selected).toEqual({
      kind: "assistant",
      campaignId: "w",
      assistantId: "s",
    });
    expect(all(parts.header).some((each) => each.type === AssistantHeader)).toBe(false);
    const header = part(parts, SideChatHeader);
    expect(header.props.name).toBe("calm-crane");
    const onAction = header.props.onAction as (action: string) => void;
    onAction("Archive");
    onAction("Delete");
    expect(assistants.run.mock.calls).toEqual([
      ["Archive", side],
      ["Delete", side],
    ]);
    // Rename is the person's title, sent against the version shown.
    await (header.props.onRename as (name: string) => Promise<void>)("Login fix");
    expect(customAgent).toHaveBeenCalledWith({
      type: "rename",
      id: "s",
      revision: 2,
      name: "Login fix",
    });
  });

  it("renames in a dialog, sends the trimmed title, and keeps the dialog with the reason", async () => {
    const onRename = vi
      .fn()
      .mockRejectedValueOnce(new Error("The side chat changed."))
      .mockResolvedValue(undefined);
    const props = { id: "s", name: "calm-crane", onRename, onAction: vi.fn() };
    const render = () => shown(() => SideChatHeader(props));
    const actions = all(await render()).find((each) => Array.isArray(each.props.actions))?.props
      .actions as { id: string }[];
    expect(actions.map(({ id }) => id)).toEqual(["rename", "archive", "delete"]);
    action(await render(), "archive");
    action(await render(), "delete");
    expect(props.onAction.mock.calls).toEqual([["Archive"], ["Delete"]]);
    action(await render(), "rename");
    type(await render(), "Title", "  Login fix  ");
    click(await render(), "Rename");
    const failed = await render();
    expect(onRename).toHaveBeenLastCalledWith("Login fix");
    expect(notices(failed)).toEqual(["The side chat changed."]);
    click(failed, "Rename");
    const done = await render();
    expect(onRename).toHaveBeenCalledTimes(2);
    expect(all(done).some((each) => each.props.labelText === "Title")).toBe(false);
  });

  it("lists them under Agents on Campaign Home, each opening its chat", async () => {
    const onAssistant = vi.fn();
    const view = campaignViews(
      [summary()],
      [
        {
          id: "chat-s",
          kind: "relay",
          customAgentId: "s",
          run: { id: "chat-s", status: "running", pending: [] },
        },
      ] as never,
      [],
      [side] as never,
    )[0];
    if (!view) throw new Error("no view");
    const home = await shown(() =>
      CampaignHome({ view, onOwner: vi.fn(), onAgent: vi.fn(), onAssistant, onItem: vi.fn() }),
    );
    const row = all(home).find((each) => each.props.label === "calm-crane");
    if (!row) throw new Error("No row calm-crane");
    call(row, "onOpen");
    expect(onAssistant).toHaveBeenCalledWith("s");
  });
});

describe("the accordions", () => {
  const handlers = () => ({
    onOwner: vi.fn(),
    onAgent: vi.fn(),
    onAssistant: vi.fn(),
    onNewAssistant: vi.fn(),
    onNewSideChat: vi.fn(),
    onItem: vi.fn(),
  });
  const view = (change: Partial<CampaignSummary> = {}) => ({
    summary: summary(change),
    owner: { id: "owner", run: { id: "owner" }, workers: ["writer", "past"] } as never,
    agents: [
      { id: "owner", label: "Work Owner", state: "idle" as const },
      { id: "writer", label: "Writer", state: "idle" as const },
      { id: "past", label: "Past", state: "idle" as const, archived: true },
      { id: "checker", label: "Checker", state: "idle" as const, startedBy: "bugs" },
    ],
    assistants: [
      { agent: { id: "bugs", name: "Bug Tracker", archived: false }, state: "idle" as const },
      { agent: { id: "old", name: "Old watcher", archived: true }, state: "idle" as const },
    ].map((entry) => ({ ...entry, agent: { ...entry.agent, revision: 1, campaign: "w" } })),
    sideChats: [],
    waiting: 0,
    held: false,
  });
  /** Everything drawn, with this file's own small components run in place. */
  const drawn = (node: unknown): Node[] =>
    elements(node).flatMap((each) => {
      const own = typeof each.type === "function" ? each.type.name : "";
      return /^(AgentLine|PullLine|TaskLine|Section|Toggle|Name|Icon|Loader)$/.test(own)
        ? drawn((each.type as Fn)(each.props))
        : [each];
    });
  const pressable = (node: unknown, label: string) =>
    drawn(node).filter(
      (each) =>
        each.props.onClick &&
        (words(each) === label ||
          words(each).startsWith(label) ||
          each.props["aria-label"] === label),
    );
  const press = (node: unknown, label: string, at = 0) => {
    const found = pressable(node, label)[at];
    if (!found) throw new Error(`No button ${label}`);
    call(found, "onClick");
  };

  it("opens the shown campaign, starts every one open, and keeps each one's rows apart", async () => {
    const acts = handlers();
    const views = [
      view(),
      { ...view({ id: "other", title: "Billing" }), agents: [], assistants: [] },
      view({ id: "old", title: "Past work", archived: true }),
    ];
    const show = () =>
      shown(() =>
        CampaignList({
          views,
          error: "",
          query: "",
          selected: { kind: "assistant", campaignId: "w", assistantId: "bugs" },
          disabled: false,
          ...acts,
        }),
      );
    const card = async (id: string) =>
      all(await show()).find(
        (each) =>
          each.type === CampaignCard &&
          (each.props.view as { summary: { id: string } }).summary.id === id,
      ) as Node;
    const isRowOpen = async (id: string, key: string) =>
      ((await card(id)).props.rowOpen as (key: string) => boolean)(key);
    expect((await card("w")).props).toMatchObject({ open: true });
    expect((await card("other")).props).toMatchObject({ open: true, selected: undefined });
    expect(await isRowOpen("w", "assistant:bugs")).toBe(false);
    call(await card("w"), "onRow", "assistant:bugs", true);
    expect(await isRowOpen("w", "assistant:bugs")).toBe(true);
    expect(await isRowOpen("other", "assistant:bugs")).toBe(false);
    call(await card("other"), "onToggle", false);
    expect((await card("other")).props.open).toBe(false);
    expect((await card("w")).props.open).toBe(true);
    // Opening the Work Owner's chat leaves the campaign folded.
    call(await card("other"), "onOwner", "other");
    expect((await card("other")).props.open).toBe(false);
    expect(acts.onOwner).toHaveBeenCalledWith("other");
    // An archived campaign is not listed (REQ-016).
    const listed = await show();
    expect(() => press(listed, "Past work")).toThrow("No button Past work");
  });

  it("keeps each database's open rows apart, and forgets campaigns it no longer lists", async () => {
    const stored = new Map<string, string>([
      [
        'code60.campaignAccordion:["/a.sqlite"]',
        JSON.stringify({ gone: { closed: true }, w: { open: ["owner"] } }),
      ],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const acts = handlers();
    let database = "/a.sqlite";
    const show = () =>
      shown(() =>
        CampaignList({
          views: [view()],
          error: "",
          query: "",
          database,
          selected: undefined,
          disabled: false,
          ...acts,
        }),
      );
    const card = async () => all(await show()).find((each) => each.type === CampaignCard) as Node;
    const managerOpen = async () =>
      ((await card()).props.rowOpen as (key: string) => boolean)("owner");
    expect(await managerOpen()).toBe(true);
    // The campaign the database no longer lists is dropped from what is kept.
    expect(JSON.parse(stored.get('code60.campaignAccordion:["/a.sqlite"]') ?? "{}")).toEqual({
      w: { open: ["owner"] },
    });
    call(await card(), "onToggle", false);
    expect((await card()).props.open).toBe(false);
    // Another database with a campaign of the same id starts from nothing, and keeps its own.
    database = "/b.sqlite";
    expect((await card()).props.open).toBe(true);
    expect(await managerOpen()).toBe(false);
    call(await card(), "onRow", "owner", true);
    expect(JSON.parse(stored.get('code60.campaignAccordion:["/b.sqlite"]') ?? "{}")).toEqual({
      w: { open: ["owner"] },
    });
    database = "/a.sqlite";
    expect((await card()).props.open).toBe(false);
  });

  it("keeps what is remembered for an archived campaign, which the database still lists", async () => {
    const key = 'code60.campaignAccordion:["/a.sqlite"]';
    const remembered = {
      old: { closed: true, open: ["owner"], folded: ["tasks"] },
      w: { open: ["owner"] },
      gone: { closed: true },
    };
    const stored = new Map<string, string>([[key, JSON.stringify(remembered)]]);
    vi.stubGlobal("localStorage", {
      getItem: (name: string) => stored.get(name) ?? null,
      setItem: (name: string, value: string) => stored.set(name, value),
    });
    const listed = [view(), view({ id: "old", title: "Past work", archived: true })];
    const output = await shown(() =>
      CampaignList({
        views: listed,
        error: "",
        query: "",
        database: "/a.sqlite",
        selected: undefined,
        disabled: false,
        ...handlers(),
      }),
    );
    // The archived one is not drawn (REQ-016), but the database lists it, so restoring it from
    // Settings, Archive brings it back as the person left it. Only the campaign it no longer
    // lists is forgotten.
    expect(
      all(output)
        .filter((each) => each.type === CampaignCard)
        .map((each) => (each.props.view as { summary: { id: string } }).summary.id),
    ).toEqual(["w"]);
    const { gone: _, ...kept } = remembered;
    expect(JSON.parse(stored.get(key) ?? "")).toEqual(kept);
  });

  it("remembers each campaign's folded sections per database, as its own open state", async () => {
    const key = (database: string) => `code60.campaignAccordion:${JSON.stringify([database])}`;
    const stored = new Map<string, string>([
      [key("/a.sqlite"), JSON.stringify({ gone: { folded: ["tasks"] } })],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (name: string) => stored.get(name) ?? null,
      setItem: (name: string, value: string) => stored.set(name, value),
    });
    let database = "/a.sqlite";
    const views = [view(), { ...view({ id: "other", title: "Billing" }), agents: [] }];
    const show = () =>
      shown(() =>
        CampaignList({
          views,
          error: "",
          query: "",
          database,
          selected: undefined,
          disabled: false,
          ...handlers(),
        }),
      );
    const card = async (id: string) =>
      all(await show()).find(
        (each) =>
          each.type === CampaignCard &&
          (each.props.view as { summary: { id: string } }).summary.id === id,
      ) as Node;
    const isOpen = async (id: string, section: string) =>
      ((await card(id)).props.sectionOpen as (section: string) => boolean)(section);
    // Every section starts open; what the database no longer lists is forgotten.
    for (const section of ["chat", "sides", "assistants", "pulls", "tasks"])
      expect(await isOpen("w", section)).toBe(true);
    expect(JSON.parse(stored.get(key("/a.sqlite")) ?? "")).toEqual({});
    call(await card("w"), "onSection", "pulls", false);
    call(await card("w"), "onSection", "tasks", false);
    expect(await isOpen("w", "pulls")).toBe(false);
    expect(await isOpen("w", "assistants")).toBe(true);
    // Each campaign keeps its own.
    expect(await isOpen("other", "pulls")).toBe(true);
    expect(JSON.parse(stored.get(key("/a.sqlite")) ?? "")).toEqual({
      w: { folded: ["pulls", "tasks"] },
    });
    call(await card("w"), "onSection", "pulls", true);
    expect(JSON.parse(stored.get(key("/a.sqlite")) ?? "")).toEqual({ w: { folded: ["tasks"] } });
    // Another database with a campaign of the same id starts open, and keeps its own.
    database = "/b.sqlite";
    expect(await isOpen("w", "tasks")).toBe(true);
    call(await card("w"), "onSection", "assistants", false);
    expect(JSON.parse(stored.get(key("/b.sqlite")) ?? "")).toEqual({
      w: { folded: ["assistants"] },
    });
    database = "/a.sqlite";
    expect(await isOpen("w", "tasks")).toBe(false);
    expect(await isOpen("w", "assistants")).toBe(true);
  });

  it("never opens or closes a campaign for its Work Owner's chat, and saves nothing for it", async () => {
    const key = 'code60.campaignAccordion:["/a.sqlite"]';
    const stored = new Map<string, string>([[key, JSON.stringify({ w: { closed: true } })]]);
    const writes: string[] = [];
    vi.stubGlobal("localStorage", {
      getItem: (name: string) => stored.get(name) ?? null,
      setItem: (name: string, value: string) => {
        writes.push(value);
        stored.set(name, value);
      },
    });
    const acts = handlers();
    let selected: Parameters<typeof CampaignList>[0]["selected"];
    const show = () =>
      shown(() =>
        CampaignList({
          views: [view()],
          error: "",
          query: "",
          database: "/a.sqlite",
          selected,
          disabled: false,
          ...acts,
        }),
      );
    const card = async () => all(await show()).find((each) => each.type === CampaignCard) as Node;
    expect((await card()).props.open).toBe(false);
    // The Work Owner's chat is shown (from Main Chat, a link, search or Relay): still closed.
    selected = { kind: "agent", campaignId: "w", runId: "owner" };
    expect((await card()).props.open).toBe(false);
    call(await card(), "onOwner", "w");
    expect((await card()).props.open).toBe(false);
    expect(acts.onOwner).toHaveBeenCalledWith("w");
    expect(writes).toEqual([]);
    expect(JSON.parse(stored.get(key) ?? "{}")).toEqual({ w: { closed: true } });
    // Something else inside it is shown: it opens, as before.
    selected = { kind: "assistant", campaignId: "w", assistantId: "bugs" };
    await show();
    expect((await card()).props.open).toBe(true);
    // Only its chevron closes it again.
    call(await card(), "onToggle", false);
    expect((await card()).props.open).toBe(false);
  });

  it("opens Home from a folded header and folds only from the chevron", () => {
    const acts = handlers();
    const card = { onToggle: vi.fn(), onRow: vi.fn(), onSection: vi.fn() };
    const output = harness().render(() =>
      CampaignCard({
        ...acts,
        ...card,
        view: view(),
        selected: { kind: "agent", campaignId: "w", runId: "owner" },
        disabled: false,
        open: false,
        rowOpen: () => false,
      }),
    );
    const header = drawn(output).find(
      (each) => each.props["aria-label"] === "Orders, Open Campaign Home",
    ) as Node;
    expect(header.props["aria-current"]).toBeUndefined();
    expect(header.props.title).toBe("Open Campaign Home");
    call(header, "onClick");
    expect(acts.onItem).toHaveBeenCalledWith({ kind: "home", campaignId: "w" });
    expect(card.onToggle).not.toHaveBeenCalled();
    const chevron = drawn(output).find(
      (each) => each.props["aria-label"] === "Expand Orders",
    ) as Node;
    expect(chevron.props["aria-expanded"]).toBe(false);
    call(chevron, "onClick");
    expect(card.onToggle).toHaveBeenCalledWith(true);
    expect(acts.onOwner).not.toHaveBeenCalled();
  });

  it("omits the Work Owner's subagents from the sidebar card", () => {
    const acts = handlers();
    const onRow = vi.fn();
    const output = harness().render(() =>
      CampaignCard({
        ...acts,
        onToggle: vi.fn(),
        onRow,
        view: view(),
        selected: undefined,
        disabled: false,
        open: true,
        rowOpen: (key) => key === "agent:writer",
      }),
    );
    const writer = elements(output).find(
      (each) =>
        typeof each.type === "function" &&
        each.type.name === "AgentLine" &&
        (each.props.row as { key: string }).key === "agent:writer",
    );
    expect(writer).toBeUndefined();
  });

  it("sends each row, chevron and + to its place without listing subagents", () => {
    const acts = handlers();
    const card = { onToggle: vi.fn(), onRow: vi.fn(), onSection: vi.fn() };
    const pull = { repository: "acme/shop", number: 7, title: "Change", state: "open" };
    const output = harness().render(() =>
      CampaignCard({
        ...acts,
        ...card,
        view: view({ pullRequests: [pull] as never }),
        selected: undefined,
        disabled: false,
        open: true,
        rowOpen: () => true,
      }),
    );
    press(output, "Orders, Open Campaign Home");
    press(output, "Main Chat");
    press(output, "Collapse Orders");
    press(output, "Bug Tracker");
    // Subagents are omitted from the sidebar card (they live in Campaign Home and Sidecar Subagents).
    expect(() => press(output, "Collapse Bug Tracker")).toThrow("No button Collapse Bug Tracker");
    expect(() => press(output, "Writer")).toThrow("No button Writer");
    expect(() => press(output, "Checker")).toThrow("No button Checker");
    // Each section's header folds it; its + adds and folds nothing.
    press(output, "Chat");
    press(output, "Side Chats");
    press(output, "Assistants");
    press(output, "Pull Requests");
    press(output, "Tasks");
    expect(card.onSection.mock.calls).toEqual([
      ["chat", false],
      ["sides", false],
      ["assistants", false],
      ["pulls", false],
      ["tasks", false],
    ]);
    press(output, "New Assistant");
    press(output, "New Task");
    expect(card.onSection).toHaveBeenCalledTimes(5);
    const [task] = drawn(output).filter((each) =>
      String(each.props["aria-label"]).startsWith("Write,"),
    );
    call(task as Node, "onClick");
    // A subagent whose work is over, and an archived assistant, are not listed (REQ-016).
    expect(() => press(output, "Past")).toThrow("No button Past");
    expect(() => press(output, "Old watcher")).toThrow("No button Old watcher");
    // Edit and Archive live in the assistant's chat header, not in the sidebar.
    expect(() => press(output, "Edit")).toThrow("No button Edit");
    const [change] = drawn(output).filter((each) =>
      String(each.props["aria-label"]).startsWith("#7 Change,"),
    );
    call(change as Node, "onClick");
    expect(card.onToggle.mock.calls).toEqual([[false]]);
    expect(card.onRow).not.toHaveBeenCalled();
    expect(acts.onOwner).toHaveBeenCalledWith("w");
    expect(acts.onAgent).not.toHaveBeenCalled();
    expect(acts.onAssistant.mock.calls).toEqual([["bugs"]]);
    expect(acts.onNewAssistant).toHaveBeenCalledWith("w");
    expect(acts.onItem.mock.calls).toEqual([
      [{ kind: "home", campaignId: "w" }],
      [{ kind: "new-task", campaignId: "w" }],
      [{ kind: "task", campaignId: "w", taskId: "t" }],
      [{ kind: "pull", campaignId: "w", number: 7 }],
    ]);
  });

  it("draws content when it first opens and keeps it, so it can slide closed", () => {
    const { render } = harness();
    const draw = (open: boolean) => {
      const show = () => Reveal({ open, children: "inside" });
      render(show);
      return renderToStaticMarkup(render(show) as never);
    };
    expect(draw(false)).not.toContain("inside");
    expect(draw(true)).toMatch(/data-open="true".*inside/);
    const closed = draw(false);
    expect(closed).toContain("inside");
    expect(closed).not.toContain("data-open");
  });
});

describe("a campaign's limits", () => {
  it("changes both, and refuses hours that cannot be saved", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(undefined);
    const onClose = vi.fn();
    const show = () =>
      shown(() =>
        CampaignSettings({
          title: "Orders",
          limits: LIMITS,
          onRename: vi.fn(),
          onLimits: save,
          onArchive: vi.fn(),
          onClose,
        }),
      );
    /** The two fields as they are now drawn. */
    const fields = (view: unknown) => {
      const drawn = all(view).find((each) => each.type === LimitFields) as Node;
      return (LimitFields as unknown as Fn)(drawn.props);
    };
    call(field(fields(await show()), "Agents may go without asking"), "onChange", {
      target: { value: "merge" },
    });
    type(fields(await show()), "Agent hours per day", "300");
    expect(button(await show(), "Save").props.disabled).toBe(true);
    expect(field(fields(await show()), "Agent hours per day").props.invalid).toBe(true);
    type(fields(await show()), "Agent hours per day", "1.5");
    call(field(await show(), "Use these limits for new campaigns"), "onChange", {
      target: { checked: true },
    });
    click(await show(), "Save");
    expect(notices(await show())).toEqual(["Offline."]);
    expect(save).toHaveBeenCalledWith({ autonomy: "merge", dailyMinutes: 90 }, true);
    expect(onClose).not.toHaveBeenCalled();
    click(await show(), "Save");
    await show();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("what an agent may not do by itself", () => {
  const action = {
    ...{ id: "a", kind: "merge" as const, title: "Merge pull request 412", about: "Add refunds" },
    ...{ commit: "abcdef0".padEnd(40, "0"), url: "https://github.com/a/b/pull/412", askedAt: "" },
  };
  const show = (onConfirm: Fn, openLink: Fn = vi.fn()) =>
    shown(() => {
      const [card] = all(
        CampaignConfirmations({
          confirmations: [action],
          openLink: openLink as never,
          onConfirm: onConfirm as never,
        }),
      ).filter((each) => each.props.action);
      return ((card as Node).type as Fn)((card as Node).props);
    });

  it("names the one action on its button and keeps it when sending fails", async () => {
    const confirm = vi
      .fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue(undefined);
    const link = vi.fn();
    const view = await show(confirm, link);
    expect(words(view)).toContain("Commit abcdef0");
    click(view, "Open on GitHub");
    expect(link).toHaveBeenCalledWith({ url: action.url });
    click(view, "Merge pull request 412");
    const failed = await show(confirm);
    expect(notices(failed)).toEqual(["Offline."]);
    click(failed, "Decline");
    expect(confirm.mock.calls).toEqual([
      [action, true],
      [action, false],
    ]);
  });
});

describe("campaign rules on the Chats page", () => {
  const agent = { id: "bugs", name: "Bug Tracker", revision: 1, archived: false, campaign: "w" };
  const proposal = (id: string, chat: object, agentName = "Work Owner") => ({
    id,
    action: "create",
    text: "Combine pending work onto one branch.",
    state: "pending",
    agent: agentName,
    chat,
    createdAt: "",
  });
  const withProposals = () =>
    summary({
      rules: [{ id: "R-1", text: "Keep PRs small.", updatedAt: "" }],
      ruleProposals: [
        proposal("p-owner", { kind: "owner" }),
        proposal("p-bugs", { kind: "assistant", id: "bugs" }, "Bug Tracker"),
      ],
    } as unknown as Partial<CampaignSummary>);
  const cards = (parts: { questions: unknown }) =>
    all(parts.questions).filter((each) => each.type === RuleProposalCard);

  it("A-006: shows the Work Owner's card in its chat and answers it through the campaign", async () => {
    const { show, calls } = page([withProposals()]);
    const shownCards = cards(await show());
    expect(shownCards.map((each) => (each.props.proposal as { id: string }).id)).toEqual([
      "p-owner",
    ]);
    await call(shownCards[0] as Node, "onAnswer", { outcome: "decline", note: "Too broad." });
    expect(calls("answerRule")).toEqual([
      {
        projectId: "stored",
        databaseEpoch: 3,
        id: "w",
        proposalId: "p-owner",
        outcome: "decline",
        note: "Too broad.",
      },
    ]);
  });

  it("shows an assistant's card only in that assistant's chat", async () => {
    const { show } = page([withProposals()], {
      customAgents: [agent],
      chat: { id: "chat-2", kind: "relay", customAgentId: "bugs" },
    });
    await show();
    await settle();
    expect(cards(await show()).map((each) => (each.props.proposal as { id: string }).id)).toEqual([
      "p-bugs",
    ]);
  });

  it("an archived campaign neither lists nor counts its proposals as waiting", () => {
    const archived = { ...withProposals(), archived: true } as CampaignSummary;
    const [view] = campaignViews([archived], [], [], []);
    expect(view?.waiting).toBe(0);
    const rendered = (CampaignHome as unknown as Fn)({
      view,
      onOwner: vi.fn(),
      onAgent: vi.fn(),
      onAssistant: vi.fn(),
      onItem: vi.fn(),
    });
    expect(
      all(rendered).filter(
        (each) =>
          typeof each.props.label === "string" && each.props.label.startsWith("Rule proposal"),
      ),
    ).toEqual([]);
  });

  it("A-007, A-011: Home lists each waiting proposal under Needs You and edits the rules", async () => {
    const { show, calls } = page([withProposals()], { customAgents: [agent] });
    const parts = await show();
    const home = (parts.sidecarHome as { node: Node }).node;
    // Home shows no card itself: each proposal links to the chat that holds it.
    expect(all(home.props.questions).filter((each) => each.type === RuleProposalCard)).toEqual([]);
    expect((home.props.view as { waiting: number }).waiting).toBe(2);
    const rules = home.props.rules as Node;
    expect(rules.type).toBe(CampaignRulesCard);
    expect(rules.props.rules).toEqual([{ id: "R-1", text: "Keep PRs small.", updatedAt: "" }]);
    await call(rules, "onSave", { action: "create", text: "Ask first." });
    expect(calls("saveRule")).toEqual([
      { projectId: "stored", databaseEpoch: 3, id: "w", action: "create", text: "Ask first." },
    ]);
    const onOwner = vi.fn();
    const onAssistant = vi.fn();
    const rendered = (CampaignHome as unknown as Fn)({
      ...home.props,
      onOwner,
      onAssistant,
    });
    const rows = all(rendered).filter(
      (each) =>
        typeof each.props.label === "string" && each.props.label.startsWith("Rule proposal"),
    );
    expect(rows.map((row) => row.props.label)).toEqual([
      "Rule proposal from Work Owner",
      "Rule proposal from Bug Tracker",
    ]);
    call(rows[0] as Node, "onOpen");
    call(rows[1] as Node, "onOpen");
    expect(onOwner).toHaveBeenCalledOnce();
    expect(onAssistant).toHaveBeenCalledWith("bugs");
    expect(renderToStaticMarkup(rendered as never)).toContain("Rules");
  });
});
