import { describe, expect, it } from "vitest";
import { chatTranscriptFilename, chatTranscriptMarkdown, hasTranscript } from "./chat-export.js";
import type { Block } from "./transcript.js";

const day = new Date("2026-12-17T10:00:00Z");
const blocks: Block[] = [
  { key: "0", type: "prompt", text: "Fix the build" },
  { key: "1", type: "thought", text: "thinking" },
  { key: "2", type: "toolCall", text: "Read file\nread / completed" },
  { key: "3", type: "message", text: "Done.\n" },
  { key: "4", type: "prompt", text: "Run the tests", automatic: true },
  { key: "5", type: "message", text: "   " },
];

describe("chat transcript export", () => {
  it("keeps the requests and replies, labelled by speaker", () => {
    expect(chatTranscriptMarkdown("Build fix", blocks, day)).toBe(
      "# Build fix\n\nExported 2026-12-17\n\n## You\n\nFix the build\n\n## Agent\n\nDone.\n\n## Code60 (automatic)\n\nRun the tests\n",
    );
  });

  it("has nothing to export until someone has said something", () => {
    expect(hasTranscript([])).toBe(false);
    expect(hasTranscript(blocks.filter((block) => block.type === "thought"))).toBe(false);
    expect(hasTranscript(blocks)).toBe(true);
  });

  it("names the file after the title and date", () => {
    expect(chatTranscriptFilename("Fix: the build / now!", day)).toBe(
      "fix-the-build-now-2026-12-17.md",
    );
    expect(chatTranscriptFilename("???", day)).toBe("chat-2026-12-17.md");
    expect(chatTranscriptFilename("a".repeat(80), day)).toBe(`${"a".repeat(60)}-2026-12-17.md`);
  });
});
