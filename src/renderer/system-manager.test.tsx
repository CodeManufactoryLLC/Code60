import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SystemManagerPage } from "./system-manager.js";

it("shows backend status without lifecycle actions or explanatory text", () => {
  const markup = renderToStaticMarkup(
    <SystemManagerPage
      api={{ automation: async () => null, onAutomationChanged: () => () => {} }}
      active={false}
    />,
  );
  expect(markup).toContain('<span class="page-title-text">Services</span>');
  expect(markup).toContain("Services");
  expect(markup).toContain("Terminals");
  expect(markup).toContain("Active Terminals");
  expect(markup).toContain("No active terminal sessions.");
  expect(markup).toContain("Backend Service");
  expect(markup).not.toContain("code60 status");
  expect(markup).not.toContain("for as long as Code60 is running");
  expect(markup).not.toContain("code60 service");
  expect(markup).toContain("Last checked:");
  expect(markup).toContain('aria-label="Refresh"');
  expect(markup).toContain('data-state="checking"');
  expect(markup).toContain("Checking…");
  for (const label of ["Install", "Repair", "Start", "Stop", "Uninstall"])
    expect(markup).not.toContain(`>${label}</button>`);
  expect(markup).not.toContain("Background service");
  expect(markup).not.toContain("data-table");
  expect(markup).not.toContain("New scheduled job");
});

it("does not claim there are no terminal sessions before the first listing arrives", () => {
  const markup = renderToStaticMarkup(
    <SystemManagerPage
      api={{
        automation: async () => null,
        onAutomationChanged: () => () => {},
        listTerminals: () => new Promise(() => {}),
      }}
      active
    />,
  );
  expect(markup).toContain("Active Terminals");
  expect(markup).not.toContain("No active terminal sessions.");
  expect(markup).not.toContain("0 sessions");
});
