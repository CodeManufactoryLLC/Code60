import type { AgentSession, PermissionAnswer, PermissionRequest } from "../../agents/index.js";
import { CODE_MODE_EXECUTE_TOOL, type PermissionRule } from "../../contracts/index.js";
import type { Clock } from "./clock.js";

/** Decides one permission request. May wait for a person; `signal` aborts when it is withdrawn. */
export type PermissionDecider = (
  request: PermissionRequest,
  signal: AbortSignal,
) => PermissionAnswer | Promise<PermissionAnswer>;

/**
 * K3 is the only code that answers ACP permission requests; nothing
 * outside `src/agents` and `src/commuter` calls `session.onPermission` except this function.
 * The answer is only ever allow or deny, so no caller can name an always-allow option
 * (`SEC-2.2.1`), even for a request a session rule allows (`SEC-2.2.7`); the ACP client picks the
 * matching once-only option, or answers cancelled when the agent offered none (`SEC-2.2.2`). A
 * withdrawn request or a failing decider denies.
 */
export function bindPermissions(session: AgentSession, decide: PermissionDecider): void {
  session.onPermission(async (request, signal) => {
    if (signal.aborted) return "deny";
    try {
      return (await decide(request, signal)) === "allow" ? "allow" : "deny";
    } catch {
      return "deny";
    }
  });
}

/** The decider for sessions that may never use a tool, such as one-turn helpers. */
export const denyAll: PermissionDecider = () => "deny";

/** One link of the policy chain: a verdict for one request. */
export type PermissionPolicyLink = (request: PermissionRequest) => PermissionRule;

/**
 * What a person may answer to an ask. `allow-session` allows it once and also lets Code60 allow
 * the same request again in the same agent session (`SEC-2.2.7`); `revoke` names a session rule
 * instead of an ask and ends that rule. The agent is still only ever answered allow or deny.
 */
export type PermissionChoice = PermissionAnswer | "allow-session" | "revoke";

/** A request waiting for a person. */
interface PermissionAsk {
  id: string;
  request: PermissionRequest;
  /** When the ask started waiting, as an ISO 8601 timestamp. */
  askedAt: string;
  /** The person may answer "allow-session": an ordinary ACP request with an exact input. */
  sessionRule: boolean;
}

/** A rule a person made with "Allow for this session", held in memory only (`SEC-2.2.7`). */
interface SessionRule {
  /** Names the rule for `revoke`; shaped like an ask ID. */
  id: string;
  title: string;
  kind: PermissionRequest["kind"];
}

/**
 * The exact request a session rule matches: its tool kind, title, MCP attribution and the digest
 * of its exact input. Undefined, so that no rule can be made or matched, for a request without
 * a reported input and for a Code Mode script, whose one decision covers only that script
 * (`SEC-4.6.5`).
 */
function sessionRuleKey(request: PermissionRequest): string | undefined {
  if (request.inputDigest === undefined) return undefined;
  if (request.script !== undefined || request.mcp?.tool === CODE_MODE_EXECUTE_TOOL)
    return undefined;
  return JSON.stringify([
    request.kind,
    request.title,
    request.mcp?.server ?? null,
    request.mcp?.tool ?? null,
    request.inputDigest,
  ]);
}

export interface PermissionGateOptions {
  clock: Clock;
  /**
   * The base policy first, then restricting policies. The strictest verdict wins (deny, then
   * ask, then allow), a policy that throws denies, and an empty chain denies.
   */
  policies: readonly PermissionPolicyLink[];
  /** Nobody can answer, so `ask` becomes deny (`SEC-2.1.3`). */
  headless: boolean;
  /** A unique ID for a new ask. */
  newId(): string;
  /** False while nobody may be asked, for example while the turn is being cancelled. */
  accepting(): boolean;
  /** Presents a new ask. The only thing a caller does for an ask is show it. */
  notify(ask: PermissionAsk): void;
  /**
   * Offers "Allow for this session" on ordinary ACP requests a person is asked about
   * (`SEC-2.2.7`). Off by default, so a gate that does not opt in never holds a session rule.
   */
  sessionRules?: boolean;
  /**
   * Records a decision made by the policy chain or by the person. `rule` is "session" when a
   * session rule allowed the request (by "policy") or the person made one (by "user").
   */
  decided(
    request: PermissionRequest,
    answer: PermissionAnswer,
    by: "policy" | "user",
    rule?: "session",
  ): void;
  /**
   * A pending ask was answered, the agent withdrew it, or a session rule was revoked. Not called
   * by `withdrawAll` or `clearSessionRules`.
   */
  changed(): void;
}

/** K3: decides, holds and withdraws permission asks. */
export interface PermissionGate {
  /** Makes this gate the session's permission answerer. */
  bind(session: AgentSession): void;
  /**
   * Asks the person about something the host itself does for the agent. No policy answers it.
   * Denied when headless, when nobody may be asked, or when `signal` aborts first.
   */
  ask(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  /**
   * Answers a pending ask, or with "revoke" ends the session rule with this ID. False when no
   * ask (or rule) has this ID any more, and for "allow-session" on an ask that may not have one.
   */
  answer(id: string, answer: PermissionChoice): boolean;
  /** Denies every pending ask without recording a decision, as when a turn ends. */
  withdrawAll(): void;
  pending(): readonly PermissionAsk[];
  /** The session rules in force, oldest first. */
  sessionRules(): readonly SessionRule[];
  /** Ends every session rule, as when the agent session or the run ends. */
  clearSessionRules(): void;
}

const STRICTNESS: Record<PermissionRule, number> = { allow: 0, ask: 1, deny: 2 };

export function createPermissionGate(options: PermissionGateOptions): PermissionGate {
  const pending = new Map<
    string,
    { ask: PermissionAsk; key: string | undefined; resolve(answer: PermissionAnswer): void }
  >();
  /** Session rules by `sessionRuleKey`. Never saved: they end with the session or the process. */
  const rules = new Map<string, SessionRule>();

  const verdict = (request: PermissionRequest): PermissionRule => {
    if (options.policies.length === 0) return "deny";
    let strictest: PermissionRule = "allow";
    for (const policy of options.policies) {
      let rule: PermissionRule;
      try {
        rule = policy(request);
      } catch {
        return "deny";
      }
      // A verdict this version does not know is treated as deny.
      if (STRICTNESS[rule] === undefined) return "deny";
      if (STRICTNESS[rule] > STRICTNESS[strictest]) strictest = rule;
    }
    return strictest;
  };

  const wait = (
    request: PermissionRequest,
    signal: AbortSignal,
    key: string | undefined,
  ): Promise<PermissionAnswer> => {
    if (signal.aborted || !options.accepting()) return Promise.resolve("deny");
    const ask: PermissionAsk = {
      id: options.newId(),
      request,
      askedAt: options.clock.now().toISOString(),
      sessionRule: key !== undefined,
    };
    return new Promise((resolve) => {
      const onAbort = () => {
        if (!pending.delete(ask.id)) return;
        resolve("deny");
        options.changed();
      };
      pending.set(ask.id, {
        ask,
        key,
        resolve(answer) {
          signal.removeEventListener("abort", onAbort);
          resolve(answer);
        },
      });
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        options.notify(ask);
      } catch {
        // An ask nobody was shown can never be answered.
        signal.removeEventListener("abort", onAbort);
        pending.delete(ask.id);
        resolve("deny");
      }
    });
  };

  const decide: PermissionDecider = (request, signal) => {
    const rule = verdict(request);
    // A person can only allow through a once-only option. Without one, nobody is asked.
    const offered = request.options ?? [];
    const allowable =
      offered.length === 0 || offered.some((option) => option.kind === "allow_once");
    if (rule !== "ask" || options.headless || !allowable) {
      const answer: PermissionAnswer = rule === "allow" ? "allow" : "deny";
      options.decided(request, answer, "policy");
      return answer;
    }
    // Only a request a person would be asked about can match a session rule, so a policy that
    // denies, and every headless or non-interactive context, still decides first.
    const key = options.sessionRules === true ? sessionRuleKey(request) : undefined;
    if (key !== undefined && rules.has(key)) {
      options.decided(request, "allow", "policy", "session");
      return "allow";
    }
    return wait(request, signal, key);
  };

  return {
    // A new agent session starts without the rules of the one before (SEC-2.2.7).
    bind(session) {
      rules.clear();
      bindPermissions(session, decide);
    },
    // Code60's own asks never make or match a session rule.
    ask(request, signal) {
      if (options.headless) {
        options.decided(request, "deny", "policy");
        return Promise.resolve("deny");
      }
      return wait(request, signal, undefined);
    },
    answer(id, answer) {
      if (answer === "revoke") {
        const found = [...rules].find(([, rule]) => rule.id === id);
        if (found === undefined) return false;
        rules.delete(found[0]);
        options.changed();
        return true;
      }
      const entry = pending.get(id);
      if (entry === undefined) return false;
      const { key } = entry;
      if (answer === "allow-session" && key === undefined) return false;
      pending.delete(id);
      const final: PermissionAnswer =
        answer === "allow" || answer === "allow-session" ? "allow" : "deny";
      if (answer === "allow-session" && key !== undefined) {
        rules.set(key, {
          id: options.newId(),
          title: entry.ask.request.title,
          kind: entry.ask.request.kind,
        });
        options.decided(entry.ask.request, final, "user", "session");
      } else options.decided(entry.ask.request, final, "user");
      entry.resolve(final);
      // Identical asks already waiting are allowed by the new rule too.
      if (answer === "allow-session")
        for (const [otherId, other] of [...pending]) {
          if (other.key !== key) continue;
          pending.delete(otherId);
          options.decided(other.ask.request, "allow", "policy", "session");
          other.resolve("allow");
        }
      options.changed();
      return true;
    },
    withdrawAll() {
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) entry.resolve("deny");
    },
    pending: () => [...pending.values()].map((entry) => entry.ask),
    sessionRules: () => [...rules.values()],
    clearSessionRules() {
      rules.clear();
    },
  };
}
