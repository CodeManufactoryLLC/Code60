import { describe, expect, it } from "vitest";
import { ALERT_PREFIXES } from "../src/application/alert-producers.js";
import { INBOX_ALERT_KEYS } from "../src/renderer/inbox-model.js";

describe("Inbox alert keys", () => {
  it("keeps the renderer's key prefixes in step with the alert producers", () => {
    expect(INBOX_ALERT_KEYS.approval).toBe(ALERT_PREFIXES.approval);
    expect(INBOX_ALERT_KEYS.planDraft).toBe(ALERT_PREFIXES.planDraft);
    expect(INBOX_ALERT_KEYS.signIn).toBe(ALERT_PREFIXES.signIn);
    expect(ALERT_PREFIXES.workflowPrefix("id").startsWith(INBOX_ALERT_KEYS.workflow)).toBe(true);
  });
});
