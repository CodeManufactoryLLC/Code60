import type * as acp from "@agentclientprotocol/sdk";
import type { Code60Session } from "./session.js";

/**
 * A slash command. Each one calls a `Code60Session` control, the same one the matching
 * `_code60/*` extension method calls, so text commands and programmatic control never drift.
 */
export interface SlashCommand {
  name: string;
  description: string;
  hint?: string;
  run(session: Code60Session, args: string): Promise<string>;
}

const onOff = (args: string): boolean | undefined => {
  const v = args.trim().toLowerCase();
  if (["on", "true", "enable", "yes"].includes(v)) return true;
  if (["off", "false", "disable", "no"].includes(v)) return false;
  return undefined;
};

const COMMANDS: SlashCommand[] = [
  {
    name: "compact",
    description: "Summarize older context to free space (optional focus instructions)",
    hint: "optional instructions for the summary",
    async run(s, args) {
      const r = await s.compact(args);
      const after =
        r.estimatedTokensAfter !== undefined
          ? ` to about ${r.estimatedTokensAfter.toLocaleString("en-US")}`
          : "";
      return `Context compacted: ${r.tokensBefore.toLocaleString("en-US")} tokens${after}.`;
    },
  },
  {
    name: "autocompact",
    description: "Turn automatic compaction on or off",
    hint: "on | off",
    async run(s, args) {
      const v = onOff(args);
      if (v === undefined)
        return `Auto-compaction is ${s.pi.autoCompactionEnabled ? "on" : "off"}. Use /autocompact on|off.`;
      s.setAutoCompaction(v);
      return `Auto-compaction ${v ? "enabled" : "disabled"}.`;
    },
  },
  {
    name: "stats",
    description: "Show token, cost and context usage",
    async run(s) {
      return s.statsText();
    },
  },
  {
    name: "budget",
    description: "Set a session cost budget and context warning",
    hint: "cost <usd|off> | warn <percent|off> | enforce on|off",
    async run(s, args) {
      const [key, value = ""] = args.trim().split(/\s+/, 2);
      if (key === "cost")
        s.setBudget({ maxSessionCostUsd: value === "off" ? null : Number(value) });
      else if (key === "warn")
        s.setBudget({ warnContextPercent: value === "off" ? null : Number(value) });
      else if (key === "enforce") s.setBudget({ enforce: onOff(value) ?? false });
      else if (key) return "Usage: /budget cost <usd|off> | warn <percent|off> | enforce on|off";
      const b = s.usage.budget;
      return `Budget: cost ${b.maxSessionCostUsd === null ? "off" : `$${b.maxSessionCostUsd}`}, context warning ${b.warnContextPercent === null ? "off" : `${b.warnContextPercent}%`}, enforce ${b.enforce ? "on" : "off"}.`;
    },
  },
  {
    name: "model",
    description: "Show or switch the model",
    hint: "provider/model-id",
    async run(s, args) {
      if (!args.trim()) return `Current model: ${s.currentModelId() ?? "none"}.`;
      return `Model set to ${await s.setModel(args.trim())}.`;
    },
  },
  {
    name: "models",
    description: "List models you have credentials for",
    async run(s) {
      const models = await s.listModels();
      if (!models.length)
        return "No models available. Configure a provider key for pi (see README).";
      return models
        .map(
          (m) =>
            `${m.id}  (${m.contextWindow.toLocaleString("en-US")} ctx${m.priced ? "" : ", unpriced"})`,
        )
        .join("\n");
    },
  },
  {
    name: "thinking",
    description: "Show or set the thinking level",
    hint: "off | minimal | low | medium | high | xhigh",
    async run(s, args) {
      if (!args.trim())
        return `Thinking level: ${s.pi.thinkingLevel} (available: ${s.pi.getAvailableThinkingLevels().join(", ")}).`;
      return `Thinking level set to ${s.setThinking(args.trim())}.`;
    },
  },
  {
    name: "tools",
    description: "Show or set the active tools",
    hint: "tool names separated by spaces",
    async run(s, args) {
      if (!args.trim()) {
        const t = s.tools();
        return `Active: ${t.active.join(", ")}\nAvailable: ${t.available.join(", ")}`;
      }
      return `Active tools: ${s.setTools(args.trim().split(/[\s,]+/)).join(", ")}.`;
    },
  },
  {
    name: "name",
    description: "Name this session",
    hint: "session name",
    async run(s, args) {
      s.setName(args);
      return `Session named "${args.trim()}".`;
    },
  },
  {
    name: "export",
    description: "Export this session to HTML",
    hint: "optional output path",
    async run(s, args) {
      return `Exported to ${await s.exportHtml(args.trim() || undefined)}.`;
    },
  },
];

const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));

export function availableCommands(): acp.AvailableCommand[] {
  return COMMANDS.map((c) => ({
    name: c.name,
    description: c.description,
    input: c.hint ? { hint: c.hint } : null,
  }));
}

/** Returns the command and its argument text if `text` invokes a Code60 command. */
export function parseCommand(text: string): { command: SlashCommand; args: string } | undefined {
  const m = /^\s*\/([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!m) return undefined;
  const command = BY_NAME.get((m[1] ?? "").toLowerCase());
  return command ? { command, args: m[2] ?? "" } : undefined;
}
