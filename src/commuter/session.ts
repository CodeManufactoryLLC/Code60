import * as acp from "@agentclientprotocol/sdk";
import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  CompactionResult,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { EventTranslator, mcpMeta, toolKind, toolTitle } from "./events.js";
import { fitUpdate, limitConfigOptions } from "./limits.js";
import { isCode60ScriptTool } from "./mcp.js";
import { PrivateImages } from "./private-images.js";
import { acpUsage, formatSnapshot, type UsageSnapshot, UsageTracker } from "./usage.js";

export type PermissionPolicy = "ask" | "auto";

/** `session/prompt` response with ACP's per-turn `usage` (not yet in the stable v1 types). */
export type PromptResult = acp.PromptResponse & { usage?: ReturnType<typeof acpUsage> };
export type QueueMode = "steer" | "follow-up";

/** Tools that change files or run commands. These, and scripts, are gated when the policy is `ask`. */
const GATED_TOOLS = new Set(["bash", "powershell", "write", "edit"]);

/** What the connected client said it supports in `initialize`. */
export interface ClientFeatures {
  compaction: boolean;
  notices: boolean;
  booleanConfig: boolean;
}

export interface SessionOptions {
  ledgerPath?: string | undefined;
  permissionPolicy?: PermissionPolicy;
}

/** Thrown by controls when the caller passed something invalid. */
export class ControlError extends Error {}

/** Thrown when no usable model credentials exist. Mapped to JSON-RPC error -32000. */
export class AuthError extends Error {}

/** Provider error messages that mean the credentials are missing or rejected. */
const AUTH_ERROR =
  /\b401\b|unauthori[sz]ed|authentication|invalid[ _-]?(x-)?api[ _-]?key|no api key|api key (is )?(missing|not (set|found|configured))|credentials? (missing|not found)/i;
/** A provider answers 403 for a rejected key, and also when the key is fine but may not spend. */
const FORBIDDEN = /\b403\b/;
/** Refusals over money or allowance. Signing in again does not help with these. */
const SPEND_REFUSAL =
  /budget|quota|\bcredits?\b|billing|payment|insufficient (funds|balance)|\blimit\b/i;
const IMAGE_ERROR = "Could not send images. Check the model and try again.";
// Even a string of JSON escapes fits Commuter's 240 KiB update limit.
const REPLY_CHUNK_CHARS = 32 * 1024;

/**
 * Whether a provider's error means the person must sign in again. A 403 about a budget, a
 * limit or credits does not: it is shown as the provider wrote it, so the person can see what
 * to fix.
 */
export function isAuthErrorMessage(message: string | undefined): boolean {
  if (!message) return false;
  return AUTH_ERROR.test(message) || (FORBIDDEN.test(message) && !SPEND_REFUSAL.test(message));
}

export function createPrivateImages(): PrivateImages {
  return new PrivateImages((error) =>
    isAuthErrorMessage(error) ? "Authentication failed for the selected model." : IMAGE_ERROR,
  );
}

/**
 * One ACP session backed by one in-process pi `AgentSession`.
 *
 * Every control a client can use (slash commands, config options, `_code60/*` methods) is a
 * method on this class, so all three entry points behave the same.
 */
export class Code60Session {
  readonly translator: EventTranslator;
  readonly usage: UsageTracker;
  permissionPolicy: PermissionPolicy;
  queueMode: QueueMode = "steer";

  private readonly alwaysAllowed = new Set<string>();
  private readonly imageToolStarts = new Map<
    string,
    Extract<AgentSessionEvent, { type: "tool_execution_start" }>
  >();
  private readonly unsubscribe: () => void;
  private sendChain: Promise<void> = Promise.resolve();
  private cancelled = false;
  private compactionSeq = 0;
  private currentCompactionId: string | undefined;
  private lastCompactionEstimate: number | undefined;

  constructor(
    readonly pi: AgentSession,
    private readonly client: acp.AgentContext,
    readonly features: ClientFeatures,
    private readonly images: PrivateImages,
    options: SessionOptions = {},
  ) {
    this.permissionPolicy = options.permissionPolicy ?? "ask";
    this.translator = new EventTranslator(
      (update) => this.notifyUpdate(update),
      pi.sessionManager.getCwd(),
    );
    this.usage = new UsageTracker(pi, {
      acpSessionId: this.id,
      cwd: this.cwd,
      ledgerPath: options.ledgerPath,
    });
    this.unsubscribe = pi.subscribe((event) => this.onEvent(event));
  }

  get id(): string {
    return this.pi.sessionId;
  }

  get cwd(): string {
    return this.pi.sessionManager.getCwd();
  }

  // ---------------------------------------------------------------- sending

  private notifyUpdate(update: acp.SessionUpdate): Promise<void> {
    return this.client.notify(acp.methods.client.session.update, {
      sessionId: this.id,
      update: fitUpdate(update),
    });
  }

  /** Run `task` after every previously queued send, preserving event order. */
  enqueue(task: () => Promise<void>): Promise<void> {
    this.sendChain = this.sendChain.then(task).catch((err) => {
      console.error(`[code60] failed to send update: ${String(err)}`);
    });
    return this.sendChain;
  }

  send(update: acp.SessionUpdate): Promise<void> {
    return this.enqueue(() => this.notifyUpdate(update));
  }

  say(text: string): Promise<void> {
    return this.send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  }

  /** Send a notice when the client supports them, otherwise an agent message. */
  notice(
    severity: "info" | "warning" | "error",
    title: string,
    description?: string,
  ): Promise<void> {
    if (this.features.notices) {
      return this.send({
        sessionUpdate: "notice",
        severity,
        title,
        description: description ?? null,
      });
    }
    return this.say(`\n\n> ${title}${description ? `: ${description}` : ""}\n\n`);
  }

  /** Send a `_code60/*` extension notification. */
  ext(method: string, params: Record<string, unknown>): Promise<void> {
    return this.enqueue(() =>
      this.client.notify(`_code60/${method}`, { sessionId: this.id, ...params }),
    );
  }

  flush(): Promise<void> {
    return this.sendChain;
  }

  // ---------------------------------------------------------------- pi events

  /** Send a finalized image reply without clipping large blocks in fitUpdate. */
  private sendImageReply(message: AssistantMessage): void {
    for (const block of message.content) {
      if (block.type === "toolCall") continue;
      const sessionUpdate = block.type === "text" ? "agent_message_chunk" : "agent_thought_chunk";
      const value = block.type === "text" ? block.text : block.thinking;
      for (let start = 0; start < value.length; ) {
        let end = Math.min(value.length, start + REPLY_CHUNK_CHARS);
        if (end < value.length && (value.codePointAt(end - 1) ?? 0) > 0xffff) end--;
        void this.send({ sessionUpdate, content: { type: "text", text: value.slice(start, end) } });
        start = end;
      }
    }
  }

  private onEvent(event: AgentSessionEvent): void {
    // A single echo can span many deltas. Forward the sanitized message once
    // pi has assembled it, keeping ordinary text turns streaming as usual.
    if (event.type === "message_update" && this.images.holdDeltas) return;
    // Pi emits start before validation and permission. ACP treats in_progress
    // as image acceptance, so forward that event only once the gate passes.
    if (event.type === "tool_execution_start" && this.images.holdDeltas) {
      this.imageToolStarts.set(event.toolCallId, event);
      return;
    }
    if (event.type === "tool_execution_end") this.imageToolStarts.delete(event.toolCallId);
    if (event.type === "agent_end") this.imageToolStarts.clear();
    switch (event.type) {
      case "message_end": {
        if (event.message.role === "assistant") {
          if (this.images.holdDeltas) this.sendImageReply(event.message);
          this.usage.record(event.message);
          this.lastCompactionEstimate = undefined;
          void this.reportUsage();
        }
        return;
      }
      case "compaction_start": {
        this.currentCompactionId = `compaction-${++this.compactionSeq}`;
        const compactionId = this.currentCompactionId;
        if (this.features.compaction) {
          void this.send({
            sessionUpdate: "compaction_update",
            compactionId,
            status: "in_progress",
          });
        }
        void this.ext("compaction", { compactionId, status: "in_progress", reason: event.reason });
        return;
      }
      case "compaction_end": {
        const compactionId = this.currentCompactionId ?? `compaction-${++this.compactionSeq}`;
        this.currentCompactionId = undefined;
        const status = event.aborted ? "cancelled" : event.result ? "completed" : "failed";
        this.lastCompactionEstimate = event.result?.estimatedTokensAfter;
        if (this.features.compaction) {
          void this.send({
            sessionUpdate: "compaction_update",
            compactionId,
            status,
            summary: event.result ? [{ type: "text", text: event.result.summary }] : null,
            error: event.errorMessage ?? null,
          });
        } else if (event.reason !== "manual" && status === "completed") {
          void this.notice(
            "info",
            "Context compacted automatically",
            `${event.result?.tokensBefore ?? "?"} tokens summarized`,
          );
        }
        void this.ext("compaction", {
          compactionId,
          status,
          reason: event.reason,
          tokensBefore: event.result?.tokensBefore ?? null,
          estimatedTokensAfter: event.result?.estimatedTokensAfter ?? null,
          error: event.errorMessage ?? null,
        });
        void this.reportUsage();
        return;
      }
      case "auto_retry_start":
        void this.notice(
          "warning",
          `Retrying model request (${event.attempt}/${event.maxAttempts})`,
          event.errorMessage,
        );
        return;
      case "thinking_level_changed":
        void this.configOptions().then((configOptions) =>
          this.send({ sessionUpdate: "config_option_update", configOptions }),
        );
        return;
      default:
        void this.enqueue(() => this.translator.handle(event));
    }
  }

  /** Push usage through the standard `usage_update`, the `_code60/usage` notification and budget checks. */
  reportUsage(): Promise<void> {
    const update = this.usage.usageUpdate(this.lastCompactionEstimate);
    if (update) void this.send({ sessionUpdate: "usage_update", ...update });
    void this.ext("usage", { ...this.usage.snapshot() });
    for (const warning of this.usage.checkBudget().warnings)
      void this.notice("warning", "Budget", warning);
    return this.flush();
  }

  // ---------------------------------------------------------------- permission gate

  /** Called by the inline pi extension before every tool runs. */
  async gate(event: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
    const start = this.imageToolStarts.get(event.toolCallId);
    this.imageToolStarts.delete(event.toolCallId);
    const decision = await this.checkPermission(event);
    if (start && !decision?.block && !this.cancelled)
      await this.enqueue(() => this.translator.handle(start));
    return decision;
  }

  private async checkPermission(event: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
    const script = isCode60ScriptTool(event.toolName);
    if (
      this.permissionPolicy === "auto" ||
      !(GATED_TOOLS.has(event.toolName) || script) ||
      this.alwaysAllowed.has(event.toolName)
    ) {
      return undefined;
    }
    const args = (event.input ?? {}) as Record<string, unknown>;
    let toolCall: acp.ToolCallUpdate | undefined;
    await this.enqueue(async () => {
      toolCall = await this.translator.announce(event.toolCallId, event.toolName, args);
    });
    const response = await this.client.request(acp.methods.client.session.requestPermission, {
      sessionId: this.id,
      toolCall:
        toolCall ??
        ({
          toolCallId: event.toolCallId,
          title: toolTitle(event.toolName, args),
          kind: toolKind(event.toolName),
          status: "pending",
          rawInput: args,
          ...mcpMeta(event.toolName),
        } as acp.ToolCallUpdate),
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        {
          optionId: "allow_always",
          // A script reaches every tool its session holds, so the standing choice says so.
          name: script
            ? "Always allow scripts in this session, including every tool call they make"
            : `Always allow ${event.toolName} in this session`,
          kind: "allow_always",
        },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
    const outcome = response.outcome;
    if (outcome.outcome === "selected" && outcome.optionId === "allow_always") {
      this.alwaysAllowed.add(event.toolName);
      return undefined;
    }
    if (outcome.outcome === "selected" && outcome.optionId === "allow") return undefined;
    await this.send({
      sessionUpdate: "tool_call_update",
      toolCallId: event.toolCallId,
      status: "failed",
      ...mcpMeta(event.toolName),
    } as acp.SessionUpdate);
    return {
      block: true,
      reason:
        outcome.outcome === "cancelled"
          ? "The prompt was cancelled before the user answered the permission request."
          : "The user rejected this tool call through the ACP client.",
    };
  }

  // ---------------------------------------------------------------- authentication

  /** Throw `AuthError` unless the current model's provider has working credentials. */
  async ensureAuthenticated(): Promise<void> {
    const model = this.pi.model;
    if (!model) {
      throw new AuthError(
        "No model with credentials is available. Set a provider API key (for example ANTHROPIC_API_KEY) or log in with pi.",
      );
    }
    const available = await this.pi.modelRuntime.getAvailable(model.provider).catch(() => []);
    if (!available.some((m) => m.id === model.id)) {
      throw new AuthError(
        `No credentials for provider "${model.provider}". Set its API key or log in with pi.`,
      );
    }
  }

  // ---------------------------------------------------------------- prompting

  async prompt(text: string, images: ImageContent[]): Promise<PromptResult> {
    if (images.length && !this.pi.model?.input.includes("image"))
      throw new ControlError("Choose a model that accepts images.");
    const budget = this.usage.checkBudget();
    if (budget.blockedReason) {
      await this.notice("error", "Budget exceeded", budget.blockedReason);
      return {
        stopReason: "refusal",
        _meta: { code60: { blocked: "budget", reason: budget.blockedReason } },
      };
    }

    if (this.pi.isStreaming) {
      const mode = this.queueMode;
      if (mode === "steer") await this.pi.steer(text, images);
      else await this.pi.followUp(text, images);
      await this.pi.waitForIdle();
      await this.flush();
      return { stopReason: "end_turn", _meta: { code60: { queued: mode } } };
    }

    await this.ensureAuthenticated();

    this.cancelled = false;
    this.usage.beginTurn();
    let error: string | undefined;
    try {
      await this.pi.prompt(text, { images });
    } catch (err) {
      if (!this.cancelled) {
        error = err instanceof Error ? err.message : String(err);
        if (isAuthErrorMessage(error)) {
          await this.flush();
          throw new AuthError(error);
        }
        if (images.length) throw new ControlError(IMAGE_ERROR);
        await this.say(`\n\nError: ${error}`);
      }
    }
    await this.flush();

    const last = this.pi.messages.findLast((m) => (m as { role?: string }).role === "assistant") as
      | AssistantMessage
      | undefined;
    let stopReason: acp.StopReason = "end_turn";
    if (this.cancelled || last?.stopReason === "aborted") {
      stopReason = "cancelled";
      await this.enqueue(() => this.translator.failOpenToolCalls());
    } else if (last?.stopReason === "length") {
      stopReason = "max_tokens";
    } else if (last?.stopReason === "error" && !error) {
      error = last.errorMessage ?? "Unknown model error";
      if (isAuthErrorMessage(error)) {
        await this.flush();
        throw new AuthError(error);
      }
      if (images.length) throw new ControlError(IMAGE_ERROR);
      await this.say(`\n\nModel error: ${error}`);
    }
    await this.flush();

    // ACP v1 has no error stop reason for a prompt turn, so errors are surfaced as text for
    // people and as `_meta.code60.error` for programs.
    const snap = this.usage.snapshot();
    return {
      stopReason,
      // Standard (unstable) ACP per-turn usage: exact token counts from pi's message_end events.
      usage: acpUsage(snap.turn.tokens),
      _meta: {
        code60: {
          ...(error ? { error } : {}),
          usage: {
            turn: snap.turn,
            sessionCostUsd: snap.session.costUsd,
            context: snap.context,
            priced: snap.priced,
          },
        },
      },
    };
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    if (this.pi.isCompacting) this.pi.abortCompaction();
    await this.pi.abort();
  }

  /** Replay the persisted conversation to the client (session/load). */
  async replayHistory(): Promise<void> {
    for (const message of this.pi.messages) {
      const m = message as { role?: string; content?: unknown };
      const blocks =
        typeof m.content === "string"
          ? [{ type: "text", text: m.content }]
          : Array.isArray(m.content)
            ? m.content
            : [];
      for (const block of blocks as Array<Record<string, unknown>>) {
        if (m.role === "user" && block.type === "text") {
          await this.send({
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: String(block.text) },
          });
        } else if (m.role === "assistant" && block.type === "text") {
          await this.send({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: String(block.text) },
          });
        } else if (m.role === "assistant" && block.type === "thinking") {
          await this.send({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: String(block.thinking) },
          });
        } else if (m.role === "assistant" && block.type === "toolCall") {
          const args = (block.arguments ?? {}) as Record<string, unknown>;
          const name = String(block.name);
          this.translator.announced.add(String(block.id));
          await this.send({
            sessionUpdate: "tool_call",
            toolCallId: String(block.id),
            title: toolTitle(name, args),
            kind: toolKind(name),
            status: "completed",
            rawInput: args,
            locations: this.translator.locations(args),
            ...mcpMeta(name),
          } as acp.SessionUpdate);
        }
      }
    }
  }

  // ---------------------------------------------------------------- controls

  async compact(instructions?: string): Promise<CompactionResult> {
    if (this.pi.isStreaming)
      throw new ControlError("Cannot compact while the agent is running; cancel first.");
    const result = await this.pi.compact(instructions?.trim() || undefined);
    await this.flush();
    return result;
  }

  abortCompaction(): boolean {
    const was = this.pi.isCompacting;
    this.pi.abortCompaction();
    return was;
  }

  setAutoCompaction(enabled: boolean): void {
    this.pi.setAutoCompactionEnabled(enabled);
  }

  async listModels(): Promise<
    Array<{ id: string; name: string; contextWindow: number; reasoning: boolean; priced: boolean }>
  > {
    const models = await this.pi.modelRuntime.getAvailable();
    return models.map((m) => ({
      id: `${m.provider}/${m.id}`,
      name: m.name,
      contextWindow: m.contextWindow,
      reasoning: m.reasoning,
      priced: m.cost.input > 0 || m.cost.output > 0,
    }));
  }

  currentModelId(): string | undefined {
    const m = this.pi.model;
    return m ? `${m.provider}/${m.id}` : undefined;
  }

  async setModel(spec: string): Promise<string> {
    const slash = spec.indexOf("/");
    if (slash <= 0) throw new ControlError(`Model must be "provider/model-id", got "${spec}".`);
    const model = this.pi.modelRuntime.getModel(spec.slice(0, slash), spec.slice(slash + 1));
    if (!model)
      throw new ControlError(`Unknown model "${spec}". Use /models to list available models.`);
    await this.pi.setModel(model);
    void this.reportUsage();
    return `${model.provider}/${model.id}`;
  }

  setThinking(level: string): string {
    type Level = Parameters<AgentSession["setThinkingLevel"]>[0];
    const levels = this.pi.getAvailableThinkingLevels();
    if (!levels.includes(level as Level)) {
      throw new ControlError(`Thinking level must be one of: ${levels.join(", ")}.`);
    }
    this.pi.setThinkingLevel(level as Level);
    return this.pi.thinkingLevel;
  }

  tools(): { active: string[]; available: string[] } {
    return {
      active: this.pi.getActiveToolNames(),
      available: this.pi.getAllTools().map((t) => t.name),
    };
  }

  setTools(names: string[]): string[] {
    const available = new Set(this.pi.getAllTools().map((t) => t.name));
    const unknown = names.filter((n) => !available.has(n));
    if (unknown.length) throw new ControlError(`Unknown tool(s): ${unknown.join(", ")}.`);
    this.pi.setActiveToolsByName(names);
    return this.pi.getActiveToolNames();
  }

  setName(name: string): void {
    if (!name.trim()) throw new ControlError("Name must not be empty.");
    this.pi.setSessionName(name.trim());
  }

  async exportHtml(path?: string): Promise<string> {
    // pi exports the full session tree, including branches no longer in the model context.
    if (
      this.pi.sessionManager
        .getEntries()
        .some(
          (entry) =>
            entry.type === "message" &&
            entry.message.role === "user" &&
            ("code60ImageDelivery" in entry.message ||
              (Array.isArray(entry.message.content) &&
                entry.message.content.some((block) => block.type === "image"))),
        )
    )
      throw new ControlError(
        "Could not export this session with private images. Use Export transcript in chat.",
      );
    return this.pi.exportToHtml(path);
  }

  async steer(text: string): Promise<"queued" | "handled" | "prompted"> {
    if (!this.pi.isStreaming) {
      void this.prompt(text, []);
      return "prompted";
    }
    return this.pi.steer(text);
  }

  async followUp(text: string): Promise<"queued" | "handled" | "prompted"> {
    if (!this.pi.isStreaming) {
      void this.prompt(text, []);
      return "prompted";
    }
    return this.pi.followUp(text);
  }

  usageSnapshot(): UsageSnapshot {
    return this.usage.snapshot();
  }

  statsText(): string {
    return formatSnapshot(this.usage.snapshot());
  }

  setBudget(patch: {
    maxSessionCostUsd?: number | null;
    warnContextPercent?: number | null;
    enforce?: boolean;
  }): UsageSnapshot["budget"] {
    const b = this.usage.budget;
    if (patch.maxSessionCostUsd !== undefined) {
      if (patch.maxSessionCostUsd !== null && !(patch.maxSessionCostUsd > 0))
        throw new ControlError("maxSessionCostUsd must be > 0 or null.");
      b.maxSessionCostUsd = patch.maxSessionCostUsd;
    }
    if (patch.warnContextPercent !== undefined) {
      const p = patch.warnContextPercent;
      if (p !== null && !(p > 0 && p <= 100))
        throw new ControlError("warnContextPercent must be in (0, 100] or null.");
      b.warnContextPercent = p;
    }
    if (patch.enforce !== undefined) b.enforce = patch.enforce;
    return { ...b };
  }

  // ---------------------------------------------------------------- config options

  private bool(
    id: string,
    name: string,
    description: string,
    value: boolean,
  ): acp.SessionConfigOption {
    if (this.features.booleanConfig)
      return { id, name, description, type: "boolean", currentValue: value };
    return {
      id,
      name,
      description,
      type: "select",
      currentValue: value ? "on" : "off",
      options: [
        { value: "on", name: "On" },
        { value: "off", name: "Off" },
      ],
    };
  }

  async configOptions(): Promise<acp.SessionConfigOption[]> {
    const models = await this.listModels().catch(() => []);
    const current = this.currentModelId();
    const modelOptions = models.map((m) => ({ value: m.id, name: m.name, description: m.id }));
    if (current && !modelOptions.some((o) => o.value === current))
      modelOptions.unshift({ value: current, name: current, description: current });
    const budget = this.usage.budget;
    const options: acp.SessionConfigOption[] = [];
    if (current) {
      options.push({
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: current,
        _meta: { code60: { image: this.pi.model?.input.includes("image") === true } },
        options: modelOptions,
      });
    }
    options.push(
      {
        id: "thinking",
        name: "Thinking",
        category: "thought_level",
        type: "select",
        currentValue: this.pi.thinkingLevel,
        options: this.pi.getAvailableThinkingLevels().map((l) => ({ value: l, name: l })),
      },
      this.bool(
        "auto_compaction",
        "Auto-compaction",
        "Compact automatically when context nears the window limit",
        this.pi.autoCompactionEnabled,
      ),
      {
        id: "permissions",
        name: "Permissions",
        category: "mode",
        type: "select",
        currentValue: this.permissionPolicy,
        options: [
          { value: "ask", name: "Ask", description: "Ask before bash, write and edit" },
          { value: "auto", name: "Auto", description: "Run every tool without asking" },
        ],
      },
      {
        id: "queue_mode",
        name: "Prompt while busy",
        type: "select",
        currentValue: this.queueMode,
        options: [
          { value: "steer", name: "Steer", description: "Deliver after the current tool calls" },
          {
            value: "follow-up",
            name: "Follow up",
            description: "Deliver after the current run finishes",
          },
        ],
      },
      {
        id: "budget_max_cost",
        name: "Session cost budget",
        type: "select",
        currentValue: budget.maxSessionCostUsd === null ? "off" : String(budget.maxSessionCostUsd),
        options: [
          { value: "off", name: "Off" },
          ...[0.5, 1, 2, 5, 10, 25, 50].map((v) => ({ value: String(v), name: `$${v}` })),
          ...(budget.maxSessionCostUsd !== null &&
          ![0.5, 1, 2, 5, 10, 25, 50].includes(budget.maxSessionCostUsd)
            ? [{ value: String(budget.maxSessionCostUsd), name: `$${budget.maxSessionCostUsd}` }]
            : []),
        ],
      },
      {
        id: "budget_warn_context",
        name: "Warn at context %",
        type: "select",
        currentValue:
          budget.warnContextPercent === null ? "off" : String(budget.warnContextPercent),
        options: [
          { value: "off", name: "Off" },
          ...[50, 70, 80, 90].map((v) => ({ value: String(v), name: `${v}%` })),
        ],
      },
      this.bool(
        "budget_enforce",
        "Enforce budget",
        "Refuse new prompts once the cost budget is reached",
        budget.enforce,
      ),
    );
    return limitConfigOptions(options);
  }

  async setConfigOption(
    configId: string,
    raw: string | boolean,
  ): Promise<acp.SessionConfigOption[]> {
    const asBool = (v: string | boolean) =>
      typeof v === "boolean" ? v : v === "on" || v === "true";
    const asStr = (v: string | boolean) => String(v);
    switch (configId) {
      case "model":
        await this.setModel(asStr(raw));
        break;
      case "thinking":
        this.setThinking(asStr(raw));
        break;
      case "auto_compaction":
        this.setAutoCompaction(asBool(raw));
        break;
      case "permissions": {
        const v = asStr(raw);
        if (v !== "ask" && v !== "auto")
          throw new ControlError(`permissions must be "ask" or "auto".`);
        this.permissionPolicy = v;
        break;
      }
      case "queue_mode": {
        const v = asStr(raw);
        if (v !== "steer" && v !== "follow-up")
          throw new ControlError(`queue_mode must be "steer" or "follow-up".`);
        this.queueMode = v;
        break;
      }
      case "budget_max_cost": {
        const v = asStr(raw);
        this.setBudget({ maxSessionCostUsd: v === "off" ? null : Number(v) });
        break;
      }
      case "budget_warn_context": {
        const v = asStr(raw);
        this.setBudget({ warnContextPercent: v === "off" ? null : Number(v) });
        break;
      }
      case "budget_enforce":
        this.setBudget({ enforce: asBool(raw) });
        break;
      default:
        throw new ControlError(`Unknown config option "${configId}".`);
    }
    return this.configOptions();
  }

  /**
   * Start pi's extensions (`session_start`), as the pi CLI does. This is what connects MCP
   * servers. Extension errors go to stderr without stack traces.
   */
  async start(): Promise<void> {
    await this.pi.bindExtensions({
      mode: "rpc",
      onError: (e) =>
        console.error(`[code60] extension ${e.extensionPath} failed on ${e.event}: ${e.error}`),
    });
  }

  /** Shut down extensions (closing MCP server connections and processes), then pi itself. */
  async dispose(): Promise<void> {
    this.unsubscribe();
    try {
      const runner = this.pi.extensionRunner;
      if (runner.hasHandlers("session_shutdown"))
        await runner.emit({ type: "session_shutdown", reason: "quit" });
    } catch (err) {
      console.error(
        `[code60] extension shutdown failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.pi.dispose();
  }
}
