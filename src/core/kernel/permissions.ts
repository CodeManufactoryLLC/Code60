import type { AgentSession, PermissionAnswer, PermissionRequest } from "../../agents/index.js";
import type { PermissionRule } from "../../contracts/index.js";
import type { Clock } from "./clock.js";

/** Decides one permission request. May wait for a person; `signal` aborts when it is withdrawn. */
export type PermissionDecider = (
  request: PermissionRequest,
  signal: AbortSignal,
) => PermissionAnswer | Promise<PermissionAnswer>;

/**
 * K3 is the only code that answers ACP permission requests (KB-ARCH-013 section 2.4); nothing
 * outside `src/agents` and `src/commuter` calls `session.onPermission` except this function.
 * The answer is only ever allow or deny, so no caller can name an always-allow option
 * (`SEC-2.2.1`); the ACP client picks the matching once-only option, or answers cancelled when
 * the agent offered none (`SEC-2.2.2`). A withdrawn request or a failing decider denies.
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

/** A request waiting for a person. */
interface PermissionAsk {
  id: string;
  request: PermissionRequest;
  /** When the ask started waiting, as an ISO 8601 timestamp. */
  askedAt: string;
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
  /** Records a decision made by the policy chain or by the person. */
  decided(request: PermissionRequest, answer: PermissionAnswer, by: "policy" | "user"): void;
  /** A pending ask was answered, or the agent withdrew it. Not called by `withdrawAll`. */
  changed(): void;
}

/** K3: decides, holds and withdraws permission asks (KB-ARCH-013 section 2.4). */
export interface PermissionGate {
  /** Makes this gate the session's permission answerer. */
  bind(session: AgentSession): void;
  /**
   * Asks the person about something the host itself does for the agent. No policy answers it.
   * Denied when headless, when nobody may be asked, or when `signal` aborts first.
   */
  ask(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  /** Answers a pending ask. False when no ask has this ID any more. */
  answer(id: string, answer: PermissionAnswer): boolean;
  /** Denies every pending ask without recording a decision, as when a turn ends. */
  withdrawAll(): void;
  pending(): readonly PermissionAsk[];
}

const STRICTNESS: Record<PermissionRule, number> = { allow: 0, ask: 1, deny: 2 };

export function createPermissionGate(options: PermissionGateOptions): PermissionGate {
  const pending = new Map<
    string,
    { ask: PermissionAsk; resolve(answer: PermissionAnswer): void }
  >();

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

  const wait = (request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> => {
    if (signal.aborted || !options.accepting()) return Promise.resolve("deny");
    const ask: PermissionAsk = {
      id: options.newId(),
      request,
      askedAt: options.clock.now().toISOString(),
    };
    return new Promise((resolve) => {
      const onAbort = () => {
        if (!pending.delete(ask.id)) return;
        resolve("deny");
        options.changed();
      };
      pending.set(ask.id, {
        ask,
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
    return wait(request, signal);
  };

  return {
    bind: (session) => bindPermissions(session, decide),
    ask(request, signal) {
      if (options.headless) {
        options.decided(request, "deny", "policy");
        return Promise.resolve("deny");
      }
      return wait(request, signal);
    },
    answer(id, answer) {
      const entry = pending.get(id);
      if (entry === undefined) return false;
      pending.delete(id);
      const final: PermissionAnswer = answer === "allow" ? "allow" : "deny";
      options.decided(entry.ask.request, final, "user");
      options.changed();
      entry.resolve(final);
      return true;
    },
    withdrawAll() {
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) entry.resolve("deny");
    },
    pending: () => [...pending.values()].map((entry) => entry.ask),
  };
}
