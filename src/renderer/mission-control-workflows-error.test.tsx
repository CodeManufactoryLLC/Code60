import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MissionControlWorkflows } from "./mission-control-workflows.js";

describe("Mission Control workflows", () => {
  it("says when the first read failed instead of showing an empty list", () => {
    const html = renderToStaticMarkup(
      <MissionControlWorkflows entries={[]} loading={false} error="Could not load workflows." />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not load workflows.");
    expect(html).not.toContain("No workflows yet");
    expect(
      renderToStaticMarkup(<MissionControlWorkflows entries={[]} loading={false} />),
    ).toContain("No workflows yet");
  });
});
