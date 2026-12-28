import {
  type AgentSpec,
  type CoreDeps,
  chatTitleFromAgent,
  generateChatTitle,
  type RunEvent,
} from "../core/index.js";

/** Who set a title: the person's is never replaced. */
export type TitleSource = "person" | "agent" | "fallback";

/** What a side chat's title needs of the assistants' catalog and of its own conversation. */
export interface SideChatTitlePorts {
  /** The title it shows now: the person's, an agent's, a fallback, or its handle's name. */
  name(): string | undefined;
  source(): TitleSource | undefined;
  /** Saves a title; false when the person's title stands or nothing could be saved. */
  save(title: string, source: Exclude<TitleSource, "person">): Promise<boolean>;
  /** A private folder for the title run. */
  helper(): Promise<string>;
}

/**
 * Titles a campaign's side chat by the chat title rules, as `ChatTitles` titles a project chat:
 * from the title its agent reports for its session, else from one separate title run after its
 * first exchange. A title the person set is never replaced.
 */
export class SideChatTitle {
  private attempted = false;
  private first: string | undefined;
  private reply = "";
  private task: AbortController | undefined;

  constructor(
    private readonly ports: SideChatTitlePorts,
    private readonly agents: () => CoreDeps["agents"],
    /** The agent a title run starts, or nothing while no provider is connected. */
    private readonly agent: () => Omit<AgentSpec, "cwd"> | undefined,
    private readonly closing: () => boolean,
  ) {}

  /** An event of the side chat's own conversation. */
  event(event: RunEvent): void {
    if (this.closing()) return;
    if (event.type === "prompt" && !event.origin) this.first ??= event.text;
    else if (event.type === "message" && this.first !== undefined && this.reply.length < 8_000)
      this.reply += event.text.slice(0, 8_000 - this.reply.length);
    else if (event.type === "sessionState" && event.state.info?.title)
      this.fromAgent(event.state.info.title);
    else if (event.type === "turnEnd" && event.stopReason === "end_turn") this.fallback();
  }

  /** The person named the chat: a title run under way stops, and none starts again. */
  named(): void {
    this.attempted = true;
    this.task?.abort();
  }

  /** The conversation is over. */
  stop(): void {
    this.task?.abort();
  }

  private fromAgent(raw: string): void {
    if (this.ports.source() === "person") return;
    const shown = chatTitleFromAgent(raw);
    if (!shown || (shown === this.ports.name() && this.ports.source() === "agent")) return;
    this.task?.abort();
    this.attempted = true;
    // An agent title must never fail the conversation.
    void this.ports.save(shown, "agent").catch(() => false);
  }

  /** Starts the fallback title run once, when the chat has a first exchange and no title. */
  private fallback(): void {
    if (this.attempted || this.ports.source() || !this.first || !this.reply.trim()) return;
    const agent = this.agent();
    if (!agent) return;
    this.attempted = true;
    const abort = new AbortController();
    this.task = abort;
    const { first, reply } = this;
    void (async () => {
      const cwd = await this.ports.helper();
      const title = await generateChatTitle(
        this.agents(),
        { ...agent, cwd },
        first,
        reply,
        abort.signal,
      );
      if (!abort.signal.aborted && !this.closing() && !this.ports.source())
        await this.ports.save(title, "fallback");
    })()
      // A title failure must never fail the conversation.
      .catch(() => {})
      .finally(() => {
        if (this.task === abort) this.task = undefined;
      });
  }
}
