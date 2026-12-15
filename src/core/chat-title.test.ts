import { describe, expect, it } from "vitest";
import { chatTitleFromAgent } from "./chat-title.js";
import { chatTitleFromAgent as exportedFromCore } from "./index.js";

describe("chatTitleFromAgent", () => {
  it("is exported from the core module", () => {
    expect(exportedFromCore).toBe(chatTitleFromAgent);
  });

  it("keeps a short title as it is", () => {
    expect(chatTitleFromAgent("Fix login bug")).toBe("Fix login bug");
  });

  it("trims wrapping quotes and surrounding whitespace", () => {
    expect(chatTitleFromAgent('"Fix login bug"')).toBe("Fix login bug");
    expect(chatTitleFromAgent("'Fix login bug'")).toBe("Fix login bug");
    expect(chatTitleFromAgent('  " Fix login bug "  ')).toBe("Fix login bug");
  });

  it("keeps a title of exactly 19 characters", () => {
    expect(chatTitleFromAgent("Fix the login pages")).toBe("Fix the login pages");
  });

  it("shortens a long title after its last whole word within 19 characters", () => {
    const shortened = chatTitleFromAgent("Refactor the authentication flow");
    expect(shortened).toBe("Refactor the");
    expect([...(shortened ?? "")].length).toBeLessThanOrEqual(19);
  });

  it("keeps the whole word when the limit falls on a word boundary", () => {
    expect(chatTitleFromAgent("Fix the login pages for mobile")).toBe("Fix the login pages");
  });

  it("drops joining punctuation left hanging before the cut word", () => {
    expect(chatTitleFromAgent("Login fixes & authentication")).toBe("Login fixes");
  });

  it("cuts a single word longer than the limit at 19 characters", () => {
    expect(chatTitleFromAgent("Supercalifragilisticexpialidocious")).toBe("Supercalifragilisti");
  });

  it("rejects empty and whitespace-only titles", () => {
    expect(chatTitleFromAgent("")).toBeUndefined();
    expect(chatTitleFromAgent("   ")).toBeUndefined();
    expect(chatTitleFromAgent("\t\n")).toBeUndefined();
    expect(chatTitleFromAgent('""')).toBeUndefined();
    expect(chatTitleFromAgent('" "')).toBeUndefined();
  });

  it("rejects titles holding control characters", () => {
    expect(chatTitleFromAgent("Fix\u0000bug")).toBeUndefined();
    expect(chatTitleFromAgent("Fix\nbug")).toBeUndefined();
    expect(chatTitleFromAgent("Fix\tbug")).toBeUndefined();
    expect(chatTitleFromAgent("Fix\u001fbug")).toBeUndefined();
    expect(chatTitleFromAgent("Fix\u007fbug")).toBeUndefined();
  });

  it("rejects a control character that sits past the 19-character cut", () => {
    expect(chatTitleFromAgent("Refactor the authentication\u0007 flow")).toBeUndefined();
  });
});
