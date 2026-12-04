import type {
  AgentSession,
  PermissionAnswer,
  PermissionHandler,
  PermissionRequest,
} from "../../agents/index.js";

/**
 * K3: the only code outside `src/agents` and `src/commuter` that answers ACP permission requests
 * (KB-ARCH-013 section 2.4, `test/permission-boundary.test.ts`). An answer is only allow or deny;
 * the ACP client selects the matching once-only option and cancels when the agent offers none
 * (SEC-2.2.1, SEC-2.2.2). A decider that throws denies.
 */
export function bindPermissions(session: AgentSession, decide: PermissionHandler): void {
  session.onPermission(async (request, signal) => {
    try {
      return await decide(request, signal);
    } catch {
      return "deny";
    }
  });
}

/** Denies every request; for turns that must never act, such as one-shot helpers. */
export const denyAll: PermissionHandler = async () => "deny";

/**
 * Maps the option a person chose to an answer. Only an `allow_once` option allows; anything else,
 * including an always option or an unknown ID, denies.
 */
export function answerFor(request: PermissionRequest, optionId: string): PermissionAnswer {
  const option = request.options?.find((item) => item.optionId === optionId);
  return option?.kind === "allow_once" ? "allow" : "deny";
}

/** A policy's verdict for one request. */
type PermissionVerdict = "allow" | "ask" | "deny";

/** One link in the policy chain. */
export type PermissionCheck = (request: PermissionRequest) => PermissionVerdict;

/** A request held until a person answers it. */
export interface PendingAsk {
  readonly id: string;
  readonly request: PermissionRequest;
}

const STRICTNESS: Record<PermissionVerdict, number> = { allow: 0, ask: 1, deny: 2 };

/**
 * The strictest verdict of every check wins, and a check that throws denies (KB-ARCH-013 section
 * 2.4). An empty chain denies.
 */
function evaluatePolicies(
  checks: readonly PermissionCheck[],
  request: PermissionRequest,
): PermissionVerdict {
  if (checks.length === 0) return "deny";
  let verdict: PermissionVerdict = "allow";
  for (const check of checks) {
    let next: PermissionVerdict;
    try {
      next = check(request);
    } catch {
      return "deny";
    }
    if (STRICTNESS[next] > STRICTNESS[verdict]) verdict = next;
  }
  return verdict;
}

export interface PermissionGateOptions {
  /** Prefix for ask IDs: `${prefix}#${n}`, unique across every gate in this process. */
  idPrefix: string;
  /** The base policy first, then restricting policies. */
  policies: readonly PermissionCheck[];
  /** False where nobody can answer (headless): `ask` becomes deny (SEC-2.1.3). */
  canAsk: boolean;
  /** False while the caller is ending or cancelling; a new ask is then denied unseen. */
  accepting(): boolean;
  /** Records a decision made by policy or by a person. Withdrawals are not decisions. */
  record(request: PermissionRequest, answer: PermissionAnswer, by: "policy" | "user"): void;
  /** Presents the held asks after each change; it only shows them, never answers. */
  notify(pending: readonly PendingAsk[], change: "added" | "settled" | "withdrawn"): void;
}

export interface PermissionGate {
  /** The handler to pass to `bindPermissions`. */
  readonly handle: PermissionHandler;
  /** A person's answer. False when the ask is no longer held. */
  answer(id: string, answer: PermissionAnswer): boolean;
  /** Denies every held ask without recording a decision, for example when the run ends. */
  withdrawAll(): void;
  pending(): readonly PendingAsk[];
}

// A restored run keeps its run ID, so ask IDs stay unique across its live instances.
let askSequence = 0;

/**
 * K3: decides each request once through the policy chain and holds asks for a person. A held ask
 * is never re-evaluated when policy changes later (SEC-2.1.6); it waits for an explicit answer,
 * its withdrawal by the agent, or `withdrawAll`.
 */
export function createPermissionGate(options: PermissionGateOptions): PermissionGate {
  const held = new Map<string, { ask: PendingAsk; resolve(answer: PermissionAnswer): void }>();
  const pending = () => [...held.values()].map((entry) => entry.ask);
  return {
    handle(request, signal) {
      const verdict = evaluatePolicies(options.policies, request);
      if (verdict !== "ask" || !options.canAsk) {
        const answer: PermissionAnswer = verdict === "allow" ? "allow" : "deny";
        options.record(request, answer, "policy");
        return Promise.resolve(answer);
      }
      if (signal.aborted || !options.accepting()) return Promise.resolve("deny");
      const id = `${options.idPrefix}#${++askSequence}`;
      return new Promise((resolve) => {
        held.set(id, { ask: { id, request }, resolve });
        signal.addEventListener(
          "abort",
          () => {
            if (!held.delete(id)) return;
            resolve("deny");
            options.notify(pending(), "settled");
          },
          { once: true },
        );
        options.notify(pending(), "added");
      });
    },
    answer(id, answer) {
      const entry = held.get(id);
      if (entry === undefined) return false;
      held.delete(id);
      options.record(entry.ask.request, answer, "user");
      options.notify(pending(), "settled");
      entry.resolve(answer);
      return true;
    },
    withdrawAll() {
      const entries = [...held.values()];
      if (entries.length === 0) return;
      held.clear();
      for (const entry of entries) entry.resolve("deny");
      options.notify([], "withdrawn");
    },
    pending,
  };
}
