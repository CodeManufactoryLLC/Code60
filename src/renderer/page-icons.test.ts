import { describe, expect, it } from "vitest";
import { isSettingsSection } from "./navigation.js";
import { hubOf, hubPages, pageIcon, topLevelIcons } from "./page-icons.js";

describe("page icons", () => {
  it("uses a primary page's own icon", () => {
    expect(pageIcon("home")).toBe("home");
    expect(pageIcon("inbox")).toBe("email");
    expect(pageIcon("projects")).toBe("folder");
    expect(pageIcon("custom-agents")).toBe("ai-agent");
  });
  it("uses the icon of the hub that lists a page, and the hub's own icon for its page", () => {
    for (const hub of Object.keys(hubPages) as (keyof typeof hubPages)[]) {
      expect(pageIcon(hub)).toBe(topLevelIcons[hub]);
      for (const id of hubPages[hub]) {
        expect(hubOf(id)).toBe(hub);
        if (!isSettingsSection(id)) expect([id, pageIcon(id)]).toEqual([id, topLevelIcons[hub]]);
      }
    }
    expect(pageIcon("usage")).toBe("settings");
    expect(pageIcon("github")).toBe("settings");
    expect(hubOf("projects")).toBeUndefined();
  });
  it("gives hub-only pages a fitting icon and falls back to a document", () => {
    expect(pageIcon("sessions")).toBe("database");
    expect(pageIcon("settings")).toBe("settings");
    expect(pageIcon("custom-agents")).toBe("ai-agent");
    // A retired page has no command or card, so nothing shows its icon.
    expect(pageIcon("apps")).toBe("document");
  });
});
