import { describe, expect, it } from "vitest";
import {
  promptSeamFailures,
  SEND_SITES,
  scanRepository,
  scanSource,
} from "../scripts/check-prompt-seam.mjs";

describe("scanning production sources for model prompt send calls", () => {
  it("counts prompt calls and ACP session/prompt handlers", () => {
    expect(scanSource("await session.prompt(text); await this.pi.prompt (text, {});")).toBe(2);
    expect(scanSource('connection.onRequest("session/prompt", handle);')).toBe(1);
  });

  it("ignores comments, other members and the word in prose", () => {
    expect(
      scanSource(
        '// session.prompt(text)\n/* x.prompt( */ const prompt = render(); renderPrompt(id); window.prompter(); const s = "a prompt (draft)";',
      ),
    ).toBe(0);
  });
});

describe("the prompt send seam", () => {
  it("accepts the repository as it is", () => {
    expect(promptSeamFailures(scanRepository())).toEqual([]);
  });

  it("rejects a send call in a new file, pointing to the governance rule", () => {
    const failures = promptSeamFailures({ "src/application/new-helper.ts": 1 }, {});
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      "src/application/new-helper.ts: 1 prompt send call(s), 0 allowed",
    );
    expect(failures[0]).toContain("EVAL-1.1.2");
  });

  it("rejects an extra send call in an allowed file", () => {
    const sites = { "src/core/run.ts": { count: 1, reason: "turns" } };
    expect(promptSeamFailures({ "src/core/run.ts": 2 }, sites)).toEqual([
      expect.stringContaining("src/core/run.ts: 2 prompt send call(s), 1 allowed"),
    ]);
  });

  it("asks for an allowance to be lowered once a send call is removed", () => {
    const sites = { "src/core/run.ts": { count: 2, reason: "turns" } };
    expect(promptSeamFailures({ "src/core/run.ts": 1 }, sites)).toEqual([
      expect.stringContaining("allows 2 prompt send call(s) but 1 found"),
    ]);
  });

  it("gives every allowed site a reason", () => {
    for (const [file, site] of Object.entries(SEND_SITES)) {
      expect(file).toMatch(/^src\//);
      expect(site.reason.trim(), file).not.toBe("");
      expect(Number.isInteger(site.count) && site.count > 0, file).toBe(true);
    }
  });
});
