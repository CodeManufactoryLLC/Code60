import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SchedulesPage } from "./schedules.js";

it("does not claim either table is empty before the first read", () => {
  const markup = renderToStaticMarkup(
    <SchedulesPage
      api={{ automation: () => new Promise(() => {}), onAutomationChanged: () => () => {} }}
      active
    />,
  );
  expect(markup).toContain('aria-label="Conversation schedules"');
  expect(markup).toContain('aria-label="Background jobs"');
  expect(markup).not.toContain("No conversation has a schedule.");
  expect(markup).not.toContain("No background jobs.");
  expect(markup).toContain("Refreshing…");
});
