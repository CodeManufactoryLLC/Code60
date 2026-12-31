import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CampaignSummary, CustomAgentSummary, OrchestrationChat } from "../../bridge/index.js";
import { generateAgentHandle } from "../../bridge/index.js";
import { handleIconUrl } from "../handle-icon.js";
import { INHERITED_ACTIVITY_TEXT } from "../inherited-activity.js";
import { CampaignCard } from "./campaign-card.js";
import { CampaignHome } from "./campaign-home.js";
import { type CampaignView, campaignViews } from "./campaign-model.js";

const summary = {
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
} as unknown as CampaignSummary;
const handle = generateAgentHandle([], () => 0);
/** The handle's icon as the markup writes it. */
const iconSrc = (handleIconUrl(handle) ?? "").replaceAll("'", "&#x27;");
const side = (id: string, name: string) =>
  ({
    id,
    name,
    revision: 1,
    archived: false,
    campaign: "w",
    kind: "side",
    agentHandle: handle,
  }) as CustomAgentSummary;
const chat = (id: string, agent: string, status: string, workers: string[] = []) =>
  ({
    id,
    kind: "relay",
    customAgentId: agent,
    run: { id, status, pending: [] },
    workers,
  }) as unknown as OrchestrationChat;
const run = (id: string) =>
  ({ record: { id, status: "running" }, view: { id, status: "running", pending: [] } }) as never;
const only = (views: CampaignView[]) => {
  const [view] = views;
  if (!view) throw new Error("no view");
  return view;
};
const noop = () => {};
const card = (view: CampaignView, props: Partial<Parameters<typeof CampaignCard>[0]> = {}) =>
  renderToStaticMarkup(
    <CampaignCard
      onOwner={noop}
      onAgent={noop}
      onAssistant={noop}
      onNewAssistant={noop}
      onNewSideChat={noop}
      onItem={noop}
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
/** The labels of a card's sections, in order. */
const sectionLabels = (html: string) =>
  [...html.matchAll(/class="campaign-section-label cds--accordion__title"[^>]*>([^<]*)</g)].map(
    ([, label]) => label,
  );
/** One section's markup, by its label. */
const section = (html: string, label: string) =>
  html.split('class="campaign-section"').find((each) => each.includes(`>${label}</span>`)) ?? "";
const names = (html: string) =>
  [...html.matchAll(/campaign-row-name"[^>]*>([^<]*)</g)].map(([, name]) => name);

describe("the Side Chats section of a campaign's card", () => {
  it("sits right below Main Chat, and with no side chat shows its heading and its + only", () => {
    const html = card(only(campaignViews([summary], [], [], [])));
    expect(sectionLabels(html)).toEqual([
      "Chat",
      "Side Chats",
      "Assistants",
      "Pull Requests",
      "Tasks",
    ]);
    const sides = section(html, "Side Chats");
    expect(sides).toContain('aria-label="New Side Chat"');
    expect(sides).not.toContain("campaign-rows");
    expect(sides).not.toContain("campaign-card-empty");
  });

  it("disables its + while the card's controls are disabled", () => {
    const sides = section(
      card(only(campaignViews([summary], [], [], [])), { disabled: true }),
      "Side Chats",
    );
    expect(sides).toMatch(/<button[^>]*aria-label="New Side Chat"[^>]*disabled=""/);
  });

  it("lists each open side chat by its title with its agent handle, and none under Assistants", () => {
    const view = only(
      campaignViews([summary], [], [], [side("a", "Login fix"), side("b", "calm-crane")]),
    );
    const html = card(view);
    // By title, as assistants are.
    expect(names(section(html, "Side Chats"))).toEqual(["calm-crane", "Login fix"]);
    expect(names(section(html, "Assistants"))).toEqual([]);
    expect(section(html, "Side Chats")).toContain(`src="${iconSrc}"`);
  });

  it("shows the spotlight on a working side chat's name, and on the label only while folded", () => {
    const view = only(
      campaignViews(
        [summary],
        [chat("c1", "a", "running"), chat("c2", "b", "idle")],
        [],
        [side("a", "Working one"), side("b", "Idle one")],
      ),
    );
    const open = section(card(view), "Side Chats");
    expect(open).toMatch(/data-spotlight="own"[^>]*>Working one</);
    expect(open).not.toMatch(/data-spotlight="[a-z]+"[^>]*>Idle one</);
    expect(open).not.toMatch(/campaign-section-label cds--accordion__title"[^>]*data-spotlight/);
    expect(open).not.toContain("agent-working-slot");
    const folded = section(card(view, { sectionOpen: (each) => each !== "sides" }), "Side Chats");
    expect(folded).toMatch(/data-spotlight="inherited"[^>]*>Side Chats</);
    expect(folded).toContain(`data-tooltip="${INHERITED_ACTIVITY_TEXT}"`);
    expect(names(folded)).toEqual([]);
  });

  it("folded, hides even the shown working side chat, as Assistants does, but keeps a waiting one", () => {
    const waiting = {
      ...chat("c3", "c", "idle"),
      optionCards: [{ id: "card" }],
    } as unknown as OrchestrationChat;
    const view = only(
      campaignViews(
        [summary],
        [chat("c1", "a", "running"), waiting],
        [],
        [side("a", "Working one"), side("c", "Asking one")],
      ),
    );
    const folded = section(
      card(view, {
        selected: { kind: "assistant", campaignId: "w", assistantId: "a" },
        sectionOpen: (each) => each !== "sides",
      }),
      "Side Chats",
    );
    expect(names(folded)).toEqual(["Asking one"]);
    expect(folded).toMatch(/data-spotlight="inherited"[^>]*>Side Chats</);
  });

  it("does not list a side chat's subagents in the sidebar, keeping inherited activity on the side chat row", () => {
    const view = only(
      campaignViews(
        [summary],
        [chat("c1", "a", "idle", ["run-1"])],
        [run("run-1")],
        [side("a", "Login fix")],
      ),
    );
    const html = section(card(view, { rowOpen: (key) => key === "side:a" }), "Side Chats");
    expect(html).not.toContain('aria-label="Subagents of Login fix"');
    expect(html).toMatch(/data-spotlight="inherited"[^>]*>Login fix</);
  });
});

describe("side chats on Campaign Home", () => {
  it("are listed under Agents with their handle, and a working one shows the spotlight", () => {
    const view = only(
      campaignViews(
        [summary],
        [chat("c1", "a", "running")],
        [],
        [side("a", "Login fix"), side("b", "calm-crane")],
      ),
    );
    const html = renderToStaticMarkup(
      <CampaignHome view={view} onOwner={noop} onAgent={noop} onAssistant={noop} onItem={noop} />,
    );
    const agents = html.slice(html.indexOf(">Agents<"), html.indexOf(">Tasks<"));
    expect(agents).toMatch(/data-spotlight="own"[^>]*>Login fix</);
    expect(agents).toContain(">calm-crane<");
    expect(agents).toContain(`src="${iconSrc}"`);
    expect(agents).toContain(`data-tooltip="${handle.name}"`);
    // Work Owner, then the two side chats: one of the three is at work.
    expect(agents).toContain("Working agents / active agents: 1/3");
  });
});
