import { expect, it } from "vitest";
import { transcriptReads } from "./transcripts.js";

it("reads saved transcripts only on destinations that show them", () => {
  expect(transcriptReads("chat")).toBe("selected");
  for (const page of ["messages", "events", "episodic-memory", "mission-control"])
    expect(transcriptReads(page)).toBe("all");
  for (const page of ["home", "search", "custom-agents", "usage", "settings", "automations"])
    expect(transcriptReads(page)).toBe("none");
});
