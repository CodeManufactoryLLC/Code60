import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Code60Session } from "./session.js";

/**
 * Inline pi extension that routes every tool call through `Code60Session.gate`, which asks
 * the ACP client for permission when the session's policy is `ask`.
 *
 * The session is created after the extension, so it is read lazily through `getSession`.
 */
export function permissionExtension(getSession: () => Code60Session | undefined): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", async (event) => {
      const session = getSession();
      return session ? session.gate(event) : undefined;
    });
  };
}
