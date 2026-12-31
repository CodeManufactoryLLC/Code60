import type { CustomAgentSummary, DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { agentLogoSource } from "./agent-logo.js";
import code60Logo from "./agent-logos/code60.svg";
import type { TimelineItem } from "./chat-timeline.js";
import { handleIconUrl } from "./handle-icon.js";
import { Icon } from "./icons.js";

export type ChatAgentIcon =
  | { mark: "work-owner"; url?: never; provider?: never }
  | {
      url: string;
      mark: "relay" | "handle" | "provider";
      /** Provider key (`agent-logo-<provider>`) for dark-mode contrast treatment on provider fallbacks. */
      provider?: string | undefined;
    };

export function sameChatAgentIcon(
  before: ChatAgentIcon | undefined,
  after: ChatAgentIcon | undefined,
): boolean {
  if (before === after) return true;
  if (!before || !after) return false;
  return (
    before.url === after.url && before.mark === after.mark && before.provider === after.provider
  );
}

const relayIcon: ChatAgentIcon = { url: code60Logo, mark: "relay" };

function providerIcon(agent: string): ChatAgentIcon {
  const { key, url } = agentLogoSource(agent);
  return { url, mark: "provider", provider: key };
}

/**
 * Resolves the current agent's permanent icon or origami handle icon for a chat page:
 * - Relay: always the Code60 "60" icon.
 * - Campaign Work Owner: its origami handle, or the chat icon until one is assigned.
 * - Custom Assistant: its origami handle icon (falling back to its provider mark or Relay's "60").
 * - Project chat: its origami handle icon (falling back to its provider mark or Relay's "60").
 */
export function resolveChatAgentIcon(
  chat: OrchestrationChat | undefined,
  customAgents: readonly CustomAgentSummary[] = [],
): ChatAgentIcon {
  if (!chat) return relayIcon;
  if (chat.kind === "relay" && !chat.customAgentId) return relayIcon;
  if (chat.customAgentId) {
    const assistant = customAgents.find((entry) => entry.id === chat.customAgentId);
    const handle = assistant?.handle ?? chat.handle;
    const url = handle && handleIconUrl(handle);
    if (url) return { url, mark: "handle" };
  } else if (chat.handle) {
    const url = handleIconUrl(chat.handle);
    if (url) return { url, mark: "handle" };
  }
  if (chat.campaign && !chat.customAgentId) return { mark: "work-owner" };
  if (chat.run?.agent) return providerIcon(chat.run.agent);
  return relayIcon;
}

/**
 * Resolves a worker/subagent run's origami handle icon, falling back to its provider mark.
 */
export function resolveWorkerAgentIcon(run: DesktopRun): ChatAgentIcon {
  if (run.record.handle) {
    const url = handleIconUrl(run.record.handle);
    if (url) return { url, mark: "handle" };
  }
  const agent = run.view?.agent ?? run.record.agent;
  return agent ? providerIcon(agent) : relayIcon;
}

function turnKeyOf(id: string): string {
  const colon = id.indexOf(":");
  return colon === -1 ? id : id.slice(0, colon);
}

export interface AgentSignatureCopy {
  text: string;
  at: string | undefined;
}

/**
 * Maps each row ID that renders the top-left Carbon AI Chat signature byline to the turn's
 * combined assistant reply text and first-reply timestamp (when a reply exists in that turn).
 *- A `steps` row always leads its agent turn's byline (with the step summary beside the icon).
 * - A `reply` row renders a standalone icon byline only when no earlier `steps` or `reply` row in
 *   the same agent turn already rendered one.
 * - Each `saved` assistant message renders its own top-left icon byline (without Copy controls).
 */
export function agentTurnSignatures(
  items: readonly TimelineItem[],
): Map<string, AgentSignatureCopy | undefined> {
  const signatures = new Map<string, AgentSignatureCopy | undefined>();
  const byTurn = new Map<string, { id: string; texts: string[]; at: string | undefined }>();
  let activeTurn: string | undefined;

  for (const item of items) {
    if (item.kind === "prompt") {
      activeTurn = undefined;
    } else if (item.kind === "steps") {
      const turn = turnKeyOf(item.id);
      activeTurn = turn;
      signatures.set(item.id, undefined);
      byTurn.set(turn, { id: item.id, texts: [], at: undefined });
    } else if (item.kind === "reply") {
      const turn = turnKeyOf(item.id);
      let entry = activeTurn === turn ? byTurn.get(turn) : undefined;
      if (!entry) {
        activeTurn = turn;
        entry = { id: item.id, texts: [], at: undefined };
        signatures.set(item.id, undefined);
        byTurn.set(turn, entry);
      }
      if (item.block.text.length > 0) entry.texts.push(item.block.text);
      if (entry.at === undefined && item.at !== undefined) entry.at = item.at;
      signatures.set(
        entry.id,
        entry.texts.length > 0 ? { text: entry.texts.join("\n\n"), at: entry.at } : undefined,
      );
    } else if (item.kind === "saved") {
      activeTurn = undefined;
      if (item.message.role === "assistant") signatures.set(item.id, undefined);
    }
  }
  return signatures;
}

export function agentTurnBylineIds(items: readonly TimelineItem[]): Set<string> {
  return new Set(agentTurnSignatures(items).keys());
}

export function ChatAgentAvatar({ icon }: { icon: ChatAgentIcon }) {
  const providerClass =
    icon.mark === "provider" && icon.provider ? ` agent-logo agent-logo-${icon.provider}` : "";
  return (
    <span className="chat-agent-avatar" aria-hidden="true">
      {icon.mark === "work-owner" ? (
        <Icon name="chat" className="chat-agent-icon" data-agent-mark={icon.mark} />
      ) : (
        <img
          className={`chat-agent-icon${providerClass}`}
          data-agent-mark={icon.mark}
          src={icon.url}
          alt=""
          width={20}
          height={20}
          draggable={false}
        />
      )}
    </span>
  );
}
