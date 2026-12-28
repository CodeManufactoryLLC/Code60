import { describe, expect, it } from "vitest";
import type {
  CampaignSummary,
  CustomAgentSummary,
  DesktopRun,
  OrchestrationChat,
} from "../../bridge/index.js";
import { generateAgentHandle } from "../../bridge/index.js";
import { accordionModel } from "./campaign-accordion.js";
import { parseAccordionState, sectionOpen, setSectionOpen } from "./campaign-accordion-state.js";
import {
  type CampaignView,
  campaignViews,
  homeWaiting,
  matchingViews,
  workerCampaign,
  workspaceCampaign,
} from "./campaign-model.js";

const summary = (change: Partial<CampaignSummary> = {}) =>
  ({
    id: "w",
    projectId: "p",
    title: "Orders",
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
const handle = generateAgentHandle([], () => 0);
const assistant = (id: string, name = id) =>
  ({ id, name, revision: 1, archived: false, campaign: "w" }) as CustomAgentSummary;
const side = (id: string, name = id, change: Partial<CustomAgentSummary> = {}) =>
  ({
    id,
    name,
    revision: 1,
    archived: false,
    campaign: "w",
    kind: "side",
    agentHandle: handle,
    ...change,
  }) as CustomAgentSummary;
const run = (id: string, status = "running") =>
  ({ record: { id, status }, view: { id, status, pending: [] } }) as unknown as DesktopRun;
const ownerChat = {
  id: "owner",
  run: { id: "owner", status: "idle", pending: [] },
  campaign: { id: "w" },
} as unknown as OrchestrationChat;
const chatOf = (id: string, agent: string, status = "idle", workers: string[] = []) =>
  ({
    id,
    kind: "relay",
    customAgentId: agent,
    run: { id, status, pending: [] },
    workers,
  }) as unknown as OrchestrationChat;
const only = (views: CampaignView[]) => {
  const [view] = views;
  if (!view) throw new Error("no view");
  return view;
};

describe("the Side Chats section's remembered state", () => {
  it("folds and opens on its own, and a state saved before side chats reads unchanged", () => {
    const folded = setSectionOpen({}, "w", "sides", false);
    expect(sectionOpen(folded, "w", "sides")).toBe(false);
    expect(sectionOpen(folded, "w", "assistants")).toBe(true);
    expect(parseAccordionState(JSON.stringify(folded))).toEqual(folded);
    const old = parseAccordionState(JSON.stringify({ w: { folded: ["assistants", "tasks"] } }));
    expect(old).toEqual({ w: { folded: ["assistants", "tasks"] } });
    expect(sectionOpen(old, "w", "sides")).toBe(true);
  });
});

describe("a campaign's side chats", () => {
  it("are kept apart from its assistants, and an archived one is not listed", () => {
    const view = only(
      campaignViews(
        [summary()],
        [ownerChat],
        [],
        [
          assistant("a", "Alpha"),
          side("s", "Fix the login"),
          side("x", "Gone", { archived: true }),
        ],
      ),
    );
    expect(view.assistants.map(({ agent }) => agent.id)).toEqual(["a"]);
    expect(view.sideChats.map(({ agent }) => agent.id)).toEqual(["s"]);
    const model = accordionModel(view);
    expect(model.assistants.map(({ key }) => key)).toEqual(["assistant:a"]);
    expect(model.sideChats).toMatchObject([
      {
        key: "side:s",
        kind: "side",
        id: "s",
        label: "Fix the login",
        handle,
        row: { kind: "assistant", campaignId: "w", assistantId: "s" },
      },
    ]);
  });

  it("list the subagents they started under them, and their work makes the campaign active", () => {
    const view = only(
      campaignViews(
        [summary()],
        [ownerChat, chatOf("side-chat", "s", "running", ["run-1"])],
        [run("run-1")],
        [side("s", "Fix the login")],
      ),
    );
    const model = accordionModel(view);
    expect(model.manager.children).toEqual([]);
    const [row] = model.sideChats;
    expect(row?.state).toBe("working");
    expect(row?.children.map(({ id }) => id)).toEqual(["run-1"]);
    expect(model.active).toBe(true);
  });

  it("say on Home when one waits on the person, and match a search by their title", () => {
    const waiting = {
      ...chatOf("side-chat", "s"),
      optionCards: [{ id: "card" }],
    } as unknown as OrchestrationChat;
    const view = only(
      campaignViews([summary()], [ownerChat, waiting], [], [side("s", "Fix the login")]),
    );
    expect(homeWaiting(view)).toEqual([{ kind: "assistant", id: "s", label: "Fix the login" }]);
    expect(view.waiting).toBe(1);
    expect(matchingViews([view], "login")).toEqual([view]);
  });

  it("browse their campaign's workspace, and their subagents belong to it", () => {
    const view = only(campaignViews([summary()], [ownerChat], [], [side("s")]));
    const chat = chatOf("side-chat", "s", "idle", ["run-1"]);
    expect(workspaceCampaign([view], chat, undefined)?.id).toBe("w");
    expect(workerCampaign([view], [chat], "run-1")).toBe(view);
  });
});
