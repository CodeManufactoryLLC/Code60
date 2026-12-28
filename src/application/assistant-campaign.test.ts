import { expect, it } from "vitest";
import { AssistantCampaign, type AssistantCampaignPorts } from "./assistant-campaign.js";

const CAMPAIGN = "6f0c2a8e-1b3d-4c5e-9f7a-8b6c5d4e3f21";

/** A campaign whose own assistant rules file says OWN ASSISTANT RULES. */
const ports = {
  campaigns: () => ({
    active: () => [{ id: CAMPAIGN, title: "Refunds", project: "/shop" }],
    ownPromptText: (_id: string, file: string) =>
      file === "assistant" ? "OWN ASSISTANT RULES for {{name}}" : undefined,
  }),
  databaseEpoch: () => 1,
} as unknown as AssistantCampaignPorts;

it("gives an assistant its campaign's own rules file and its special instructions", () => {
  const text = new AssistantCampaign(ports, CAMPAIGN, "a1").rules("Tracker", "Watch the bugs.");
  expect(text).toContain("OWN ASSISTANT RULES for Tracker");
  expect(text).toContain("--- Special instructions ---\nWatch the bugs.");
});

it("gives a side chat the built-in side chat rules, whatever the campaign's file says", () => {
  const text = new AssistantCampaign(ports, CAMPAIGN, "s1", true).rules("humble-fox", "");
  expect(text.startsWith("--- Campaign side chat ---\n")).toBe(true);
  expect(text).toContain('a side chat in the campaign "Refunds"');
  expect(text).toContain(`campaign:${CAMPAIGN}`);
  expect(text).toContain("/shop");
  expect(text).not.toContain("OWN ASSISTANT RULES");
  expect(text).not.toContain("Special instructions");
});

it("attaches no special instructions to a side chat even when some are passed", () => {
  const text = new AssistantCampaign(ports, CAMPAIGN, "s1", true).rules(
    "x",
    "Look after releases.",
  );
  expect(text).not.toContain("Look after releases.");
});
