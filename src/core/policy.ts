import { type PermissionRequest, TOOL_KINDS } from "../agents/index.js";
import { CODE_MODE_EXECUTE_TOOL } from "../contracts/index.js";
import type { PermissionPolicyLink } from "./kernel/index.js";
import type { Mode, PermissionPolicy, PermissionRule, ToolKind } from "./types.js";
import { UsageError } from "./types.js";

export interface PolicyOverrides {
  allow?: readonly ToolKind[];
  allowAll?: boolean;
  /** Desktop orchestration preference, sampled when each request arrives. */
  orchestrationAutoApproval?: () => boolean;
}

/** Decides one permission request. Flags win, then the policy; headless mode turns `ask` into `deny`. */
export function decide(
  kind: ToolKind,
  policy: PermissionPolicy,
  mode: Mode,
  overrides: PolicyOverrides = {},
): PermissionRule {
  if (mode === "interactive" && overrides.orchestrationAutoApproval)
    return overrides.orchestrationAutoApproval() ? "allow" : "ask";
  if (overrides.allowAll || overrides.allow?.includes(kind)) return "allow";
  const rule = policy[kind] ?? policy.default;
  return rule === "ask" && mode === "headless" ? "deny" : rule;
}

/**
 * The base policy of the kernel's permission chain (KB-ARCH-013 section 2.4): a narrowly scoped
 * structured override first, then the flags, auto-approval preference and configured rules of
 * `decide`. Restricting policies are chained after it and can only make the verdict stricter.
 */
export function basePolicy(
  policy: PermissionPolicy,
  mode: Mode,
  overrides: PolicyOverrides = {},
  allowPermission?: (request: PermissionRequest) => boolean,
): PermissionPolicyLink {
  return (request) =>
    allowPermission?.(request)
      ? "allow"
      : decide(
          // A Code Mode script can call any tool its session holds, so it is judged as `execute`
          // whatever kind the provider reports for the call (`SEC-4.6.5`).
          request.mcp?.tool === CODE_MODE_EXECUTE_TOOL ? "execute" : request.kind,
          policy,
          mode,
          overrides,
        );
}

export function parseToolKinds(values: readonly string[]): ToolKind[] {
  return values.map((value) => {
    if (!(TOOL_KINDS as readonly string[]).includes(value)) {
      throw new UsageError(
        `unknown tool-call kind '${value}' for --allow (expected one of: ${TOOL_KINDS.join(", ")})`,
      );
    }
    return value as ToolKind;
  });
}
