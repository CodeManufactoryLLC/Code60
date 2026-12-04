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
