import { expect, it, vi } from "vitest";
import { requestSettingsSection } from "./settings-request.js";
import { initialTabs, type PageTabs } from "./tabs.js";

it("shows a Settings section as a link: its section, one more page request and the tab", () => {
  let requests = 4;
  let tabs: PageTabs = initialTabs;
  const ports = {
    setSettingsSection: vi.fn(),
    setPageRequests: vi.fn((update) => {
      requests = typeof update === "function" ? update(requests) : update;
    }),
    setTabs: vi.fn((update) => {
      tabs = typeof update === "function" ? update(tabs) : update;
    }),
  };
  requestSettingsSection(ports, "updates", "select");
  expect(ports.setSettingsSection).toHaveBeenCalledWith("updates");
  expect(requests).toBe(5);
  expect(tabs.active).toBe("settings");
  // The same section again still counts a request, so the sidebar follows it.
  requestSettingsSection(ports, "keyboard-shortcuts", "open");
  expect(ports.setSettingsSection).toHaveBeenLastCalledWith("keyboard-shortcuts");
  expect(requests).toBe(6);
  expect(tabs.active).toBe("settings");
  expect(tabs.open).toContain("settings");
});
