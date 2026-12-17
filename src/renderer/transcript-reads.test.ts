import { expect, it } from "vitest";
import { transcriptReads } from "./transcripts.js";

it("reads saved transcripts only on destinations that show them", () => {
  expect(transcriptReads("chat")).toBe("selected");
  for (const page of ["messages", "events", "mission-control"])
    expect(transcriptReads(page)).toBe("all");
  // The removed Memory Tester's id reads none.
  for (const page of [
    "home",
    "search",
    "custom-agents",
    "usage",
    "settings",
    "automations",
    "episodic-memory",
  ])
    expect(transcriptReads(page)).toBe("none");
});
