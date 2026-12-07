import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GLOBAL_RULES_LIMIT } from "../bridge/index.js";
import { RulesSettings, rulesDraftState } from "./rules-settings.js";

describe("Rules settings", () => {
  it("shows a labelled rules field that stays disabled until the rules load", () => {
    const html = renderToStaticMarkup(
      <RulesSettings
        active
        api={{ readGlobalRules: async () => ({ rules: "" }), saveGlobalRules: async () => {} }}
      />,
    );
    expect(html).toContain(">Rules<");
    expect(html).toContain("Rules for all agents");
    expect(html).toMatch(/<textarea[^>]*disabled/);
    expect(html).toContain(`maxLength="${GLOBAL_RULES_LIMIT}"`);
  });
});

describe("rules draft state", () => {
  it("offers Save only for a loaded, changed draft within the limit", () => {
    expect(rulesDraftState(null, "", false)).toEqual({
      canSave: false,
      reason: "Rules are not loaded.",
    });
    expect(rulesDraftState("Be brief.", "Be brief.\n", false)).toEqual({
      canSave: false,
      reason: "No changes to save.",
    });
    expect(rulesDraftState("Be brief.", "Be brief.\nUse metric units.", false)).toEqual({
      canSave: true,
    });
    // Clearing the field is a change: it removes the rules.
    expect(rulesDraftState("Be brief.", "", false)).toEqual({ canSave: true });
    expect(rulesDraftState("", "x", true)).toEqual({ canSave: false, reason: "Saving." });
    expect(rulesDraftState("", "x".repeat(GLOBAL_RULES_LIMIT + 1), false).canSave).toBe(false);
  });
});
