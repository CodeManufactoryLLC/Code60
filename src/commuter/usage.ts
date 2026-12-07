import { appendFileSync } from "node:fs";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** Token counts for one message, one turn, one model or a whole session. */
export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Reasoning tokens (a subset of `output`) when the provider reports them. */
  reasoning: number;
  total: number;
}

export interface ModelUsage {
  tokens: TokenCounts;
  costUsd: number;
  /** False when the model has no pricing in pi's catalog (local or custom models). */
  priced: boolean;
  messages: number;
}

export interface ContextSnapshot {
  /** Tokens currently in context, or null when unknown (right after compaction). */
  used: number | null;
  size: number;
  percent: number | null;
  autoCompaction: boolean;
  /** Context size at which pi compacts automatically (`contextWindow - reserveTokens`). */
  autoCompactAt: number | null;
  tokensUntilAutoCompact: number | null;
}

export interface UsageSnapshot {
  currency: "USD";
  /** Usage of the most recent prompt turn (including any tool loop it ran). */
  turn: { tokens: TokenCounts; costUsd: number; messages: number };
  /** Cumulative session usage as persisted by pi; survives session/load. */
  session: { tokens: TokenCounts; costUsd: number; messages: number };
  /** Per-model usage since this agent process attached to the session. */
  byModel: Record<string, ModelUsage>;
  /** False if any model used in this session lacks pricing, so `costUsd` is a lower bound. */
  priced: boolean;
  context: ContextSnapshot | null;
  budget: BudgetSettings;
}

export interface BudgetSettings {
  maxSessionCostUsd: number | null;
  warnContextPercent: number | null;
  enforce: boolean;
}

export interface BudgetCheck {
  warnings: string[];
  /** Set when `enforce` is on and a hard limit is exceeded. */
  blockedReason?: string;
}

const emptyTokens = (): TokenCounts => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  total: 0,
});

function addTokens(into: TokenCounts, msg: AssistantMessage): void {
  const u = msg.usage;
  into.input += u.input ?? 0;
  into.output += u.output ?? 0;
  into.cacheRead += u.cacheRead ?? 0;
  into.cacheWrite += u.cacheWrite ?? 0;
  into.reasoning += u.reasoning ?? 0;
  into.total += u.totalTokens ?? 0;
}

function messageCost(msg: AssistantMessage): number {
  return msg.usage.cost?.total ?? 0;
}

/**
 * Tracks token, cost and context usage for one Code60 session.
 *
 * pi already prices every assistant message and persists cumulative totals, so this class
 * only aggregates and reshapes those numbers for ACP clients. It never prices anything itself.
 */
export class UsageTracker {
  private turnTokens = emptyTokens();
  private turnCost = 0;
  private turnMessages = 0;
  private readonly byModel = new Map<string, ModelUsage>();
  readonly budget: BudgetSettings = {
    maxSessionCostUsd: null,
    warnContextPercent: null,
    enforce: false,
  };
  private warned = new Set<string>();

  constructor(
    private readonly pi: AgentSession,
    private readonly meta: { acpSessionId: string; cwd: string; ledgerPath?: string | undefined },
  ) {}

  beginTurn(): void {
    this.turnTokens = emptyTokens();
    this.turnCost = 0;
    this.turnMessages = 0;
  }

  /** Record one completed assistant message. */
  record(msg: AssistantMessage): void {
    addTokens(this.turnTokens, msg);
    this.turnCost += messageCost(msg);
    this.turnMessages += 1;

    const key = `${msg.provider}/${msg.model}`;
    let entry = this.byModel.get(key);
    if (!entry) {
      entry = {
        tokens: emptyTokens(),
        costUsd: 0,
        priced: this.isPriced(msg.provider, msg.model),
        messages: 0,
      };
      this.byModel.set(key, entry);
    }
    addTokens(entry.tokens, msg);
    entry.costUsd += messageCost(msg);
    entry.messages += 1;

    if (this.meta.ledgerPath) {
      const line = {
        ts: new Date(msg.timestamp ?? Date.now()).toISOString(),
        sessionId: this.meta.acpSessionId,
        cwd: this.meta.cwd,
        model: key,
        stopReason: msg.stopReason,
        tokens: {
          input: msg.usage.input,
          output: msg.usage.output,
          cacheRead: msg.usage.cacheRead,
          cacheWrite: msg.usage.cacheWrite,
          reasoning: msg.usage.reasoning ?? 0,
          total: msg.usage.totalTokens,
        },
        costUsd: messageCost(msg),
        costFromProvider: msg.usage.cost?.totalFromProvider ?? false,
      };
      try {
        appendFileSync(this.meta.ledgerPath, `${JSON.stringify(line)}\n`);
      } catch (err) {
        console.error(`[code60] failed to append usage ledger: ${String(err)}`);
      }
    }
  }

  private isPriced(provider: string, modelId: string): boolean {
    const model = this.pi.modelRuntime.getModel(provider, modelId) ?? this.pi.model;
    if (!model || model.provider !== provider || model.id !== modelId) {
      return model ? hasPricing(model.cost) : false;
    }
    return hasPricing(model.cost);
  }

  context(): ContextSnapshot | null {
    const usage = this.pi.getContextUsage();
    if (!usage) return null;
    const model = this.pi.model;
    const reserve = model ? this.pi.settingsManager.getCompactionReserveTokens(model) : null;
    const autoCompaction = this.pi.autoCompactionEnabled;
    const autoCompactAt = reserve !== null ? Math.max(0, usage.contextWindow - reserve) : null;
    return {
      used: usage.tokens,
      size: usage.contextWindow,
      percent: usage.percent,
      autoCompaction,
      autoCompactAt,
      tokensUntilAutoCompact:
        autoCompactAt !== null && usage.tokens !== null
          ? Math.max(0, autoCompactAt - usage.tokens)
          : null,
    };
  }

  snapshot(): UsageSnapshot {
    const stats = this.pi.getSessionStats();
    const byModel = Object.fromEntries(this.byModel);
    const currentModelPriced = this.pi.model ? hasPricing(this.pi.model.cost) : false;
    const priced = currentModelPriced && [...this.byModel.values()].every((m) => m.priced);
    return {
      currency: "USD",
      turn: { tokens: { ...this.turnTokens }, costUsd: this.turnCost, messages: this.turnMessages },
      session: {
        tokens: {
          input: stats.tokens.input,
          output: stats.tokens.output,
          cacheRead: stats.tokens.cacheRead,
          cacheWrite: stats.tokens.cacheWrite,
          reasoning: [...this.byModel.values()].reduce((n, m) => n + m.tokens.reasoning, 0),
          total: stats.tokens.total,
        },
        costUsd: stats.cost,
        messages: stats.assistantMessages,
      },
      byModel,
      priced,
      context: this.context(),
      budget: { ...this.budget },
    };
  }

  /**
   * Fields for the standard ACP `usage_update`. Returns undefined when the context size is
   * unknown, so callers skip the update instead of reporting a wrong number.
   */
  usageUpdate(
    fallbackUsedTokens?: number,
  ): { used: number; size: number; cost: { amount: number; currency: string } } | undefined {
    const usage = this.pi.getContextUsage();
    if (!usage) return undefined;
    const used = usage.tokens ?? fallbackUsedTokens;
    if (used === undefined || used === null) return undefined;
    const int = (n: number) => Math.max(0, Math.round(n));
    return {
      used: int(used),
      size: int(usage.contextWindow),
      cost: { amount: this.pi.getSessionStats().cost, currency: "USD" },
    };
  }

  /** Check budgets. Warnings are returned once per threshold crossing. */
  checkBudget(): BudgetCheck {
    const result: BudgetCheck = { warnings: [] };
    const cost = this.pi.getSessionStats().cost;
    const { maxSessionCostUsd, warnContextPercent, enforce } = this.budget;

    if (maxSessionCostUsd !== null && cost >= maxSessionCostUsd) {
      const msg = `Session cost $${cost.toFixed(4)} reached the budget of $${maxSessionCostUsd.toFixed(2)}.`;
      if (enforce) result.blockedReason = msg;
      else if (!this.warned.has("cost")) result.warnings.push(msg);
      this.warned.add("cost");
    } else {
      this.warned.delete("cost");
    }

    const ctx = this.pi.getContextUsage();
    if (warnContextPercent !== null && ctx?.percent != null && ctx.percent >= warnContextPercent) {
      if (!this.warned.has("context")) {
        result.warnings.push(
          `Context is ${ctx.percent.toFixed(0)}% full (warning threshold ${warnContextPercent}%). Consider /compact.`,
        );
      }
      this.warned.add("context");
    } else {
      this.warned.delete("context");
    }
    return result;
  }
}

function hasPricing(cost: { input: number; output: number } | undefined): boolean {
  return !!cost && (cost.input > 0 || cost.output > 0);
}

/** Exact per-turn token counts in the shape of ACP's prompt-response `usage`. */
export function acpUsage(t: TokenCounts): {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number | null;
  cachedReadTokens: number;
  cachedWriteTokens: number;
} {
  const int = (n: number) => Math.max(0, Math.round(n));
  return {
    totalTokens: int(t.total),
    inputTokens: int(t.input),
    outputTokens: int(t.output),
    thoughtTokens: t.reasoning > 0 ? int(t.reasoning) : null,
    cachedReadTokens: int(t.cacheRead),
    cachedWriteTokens: int(t.cacheWrite),
  };
}

/** Plain-text rendering of a snapshot, used by `/stats`. */
export function formatSnapshot(s: UsageSnapshot): string {
  const n = (v: number) => v.toLocaleString("en-US");
  const usd = (v: number) => `$${v.toFixed(4)}${s.priced ? "" : " (some models unpriced)"}`;
  const lines = [
    `Session: ${n(s.session.tokens.total)} tokens (in ${n(s.session.tokens.input)}, out ${n(s.session.tokens.output)}, cache read ${n(s.session.tokens.cacheRead)}, cache write ${n(s.session.tokens.cacheWrite)}), cost ${usd(s.session.costUsd)}`,
    `Last turn: ${n(s.turn.tokens.total)} tokens over ${s.turn.messages} model call(s), cost ${usd(s.turn.costUsd)}`,
  ];
  if (s.context) {
    const used = s.context.used === null ? "unknown (just compacted)" : n(s.context.used);
    const pct = s.context.percent === null ? "" : ` (${s.context.percent.toFixed(1)}%)`;
    lines.push(`Context: ${used} / ${n(s.context.size)}${pct}`);
    if (s.context.autoCompaction && s.context.autoCompactAt !== null) {
      lines.push(
        `Auto-compaction at ${n(s.context.autoCompactAt)} tokens${s.context.tokensUntilAutoCompact !== null ? `, ${n(s.context.tokensUntilAutoCompact)} to go` : ""}`,
      );
    } else {
      lines.push("Auto-compaction: off");
    }
  }
  for (const [model, m] of Object.entries(s.byModel)) {
    lines.push(
      `  ${model}: ${n(m.tokens.total)} tokens, $${m.costUsd.toFixed(4)}${m.priced ? "" : " (unpriced)"}`,
    );
  }
  return lines.join("\n");
}
