import { expect, it } from "vitest";
import { mcpAuthenticationOutcome } from "./mcp-authentication.js";

it("says in a few words what a finished sign-in request did", () => {
  expect(mcpAuthenticationOutcome("credential-write")).toBe("Credential saved.");
  expect(mcpAuthenticationOutcome("credential-forget")).toBe("Credential forgotten.");
  expect(mcpAuthenticationOutcome("sign-out", "signed-out")).toBe("Signed out.");
  expect(mcpAuthenticationOutcome("sign-out", "deletion-uncertain")).toBe(
    "Signed out. Secure cleanup is incomplete.",
  );
  expect(mcpAuthenticationOutcome("cancel")).toBe("Sign-in cancelled.");
  expect(mcpAuthenticationOutcome("status")).toBeUndefined();
  expect(mcpAuthenticationOutcome("preview")).toBeUndefined();
});
