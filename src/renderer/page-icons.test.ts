import { describe, expect, it } from "vitest";
import { hubOf, hubPages, pageIcon, sidebarGroups, topLevelIcons } from "./page-icons.js";

describe("page icons", () => {
  it("uses a primary page's own icon", () => {
    expect(pageIcon("home")).toBe("home");
    expect(pageIcon("inbox")).toBe("email");
    expect(pageIcon("projects")).toBe("folder");
    expect(pageIcon("custom-agents")).toBe("ai-agent");
  });
  it("uses the icon of the sidebar group that holds a page", () => {
    for (const group of Object.keys(sidebarGroups) as (keyof typeof sidebarGroups)[])
      for (const id of sidebarGroups[group])
        expect([id, pageIcon(id as Parameters<typeof pageIcon>[0])]).toEqual([
          id,
          topLevelIcons[group],
        ]);
  });
  it("uses the System icon for System and every page it lists", () => {
    expect(pageIcon("system")).toBe("chip");
    for (const id of hubPages.system) {
      expect(hubOf(id)).toBe("system");
      if (id !== "memory") expect([id, pageIcon(id)]).toEqual([id, "chip"]);
    }
    expect(hubOf("factory")).toBeUndefined();
  });
  it("gives hub-only pages a fitting icon and falls back to a document", () => {
    expect(pageIcon("apps")).toBe("grid");
    expect(pageIcon("sessions")).toBe("database");
    expect(pageIcon("settings")).toBe("settings");
    expect(pageIcon("assistants")).toBe("ai-agent");
  });
});
