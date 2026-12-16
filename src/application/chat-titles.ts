import {
  type AgentSpec,
  type CoreDeps,
  chatTitleFromAgent,
  generateChatTitle,
} from "../core/index.js";
import type { ChatSession } from "./conversation-coordinator.js";

export interface ChatTitlesPorts {
  agents: () => CoreDeps["agents"];
  /** The agent a title run starts, or nothing while no provider is set up. */
  titleAgent(): Promise<AgentSpec> | undefined;
  /** The instructions of the title run. */
  titlePrompt(): string;
  persistChatSoon(session: ChatSession): void;
  closing(): boolean;
  changed(): void;
}

/** Names a chat: from the title its agent reports, else from one separate title run. */
export class ChatTitles {
  constructor(private readonly ports: ChatTitlesPorts) {}

  /** Starts the fallback title run once, when the chat has a first exchange and no title. */
  titleChat(session: ChatSession): void {
    if (
      session.title ||
      session.titleAttempted ||
      this.ports.closing() ||
      session.revoked ||
      session.updatesPaused
    )
      return;
    const visible = session.chatEvents.filter(
      (_, index) => session.checkpoints?.visible(session.run?.id ?? "", index) !== false,
    );
    const first = visible.find(
      ({ event }) => event.type === "prompt" && event.origin !== "automatic",
    )?.event;
    if (first?.type !== "prompt") return;
    let reply = "";
    for (const { event } of visible) {
      if (event.type === "message") reply += event.text.slice(0, 8_000 - reply.length);
      if (reply.length === 8_000) break;
    }
    if (!reply.trim()) return;
    const agent = this.ports.titleAgent();
    if (!agent) return;
    session.titleAttempted = true;
    const abort = new AbortController();
    const done = (async () => {
      const title = await generateChatTitle(
        this.ports.agents(),
        await agent,
        first.text,
        reply,
        abort.signal,
        this.ports.titlePrompt(),
      );
      if (!abort.signal.aborted && !session.revoked && !session.title) {
        session.title = title;
        session.titleSource = "fallback";
        this.ports.persistChatSoon(session);
        this.ports.changed();
      }
    })()
      // A title failure must never fail the conversation.
      .catch(() => {})
      .finally(() => {
        session.titleTask = undefined;
      });
    session.titleTask = { abort, done };
  }

  /** Shows a title the agent reported for its session, unless a person named the chat. */
  applyAgentTitle(session: ChatSession, raw: string): void {
    try {
      if (this.ports.closing() || session.revoked || session.updatesPaused) return;
      if (session.titleSource === "person") return;
      const shown = chatTitleFromAgent(raw);
      if (!shown) return;
      if (shown === session.title && session.titleSource === "agent") return;
      session.titleTask?.abort.abort();
      session.title = shown;
      session.titleSource = "agent";
      session.titleAttempted = true;
      this.ports.persistChatSoon(session);
      this.ports.changed();
    } catch {
      // An agent title must never fail the conversation; the fallback run stays eligible.
    }
  }
}
