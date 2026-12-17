import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import { mergeHistoryEvents, readHistoryFile } from "./history-files.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "code60-history-files-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("saved history reads", () => {
  it("reads a file within its limit and refuses a larger file or a link", async () => {
    const file = join(directory, "events.jsonl");
    await writeFile(file, "saved");
    expect(await readHistoryFile(file, 5)).toBe("saved");
    await expect(readHistoryFile(file, 2)).rejects.toThrow("too large");
    const link = join(directory, "link");
    await symlink(file, link);
    await expect(readHistoryFile(link, 100)).rejects.toThrow();
  });

  it("deduplicates disk/live copies by multiplicity without dropping repeated events", () => {
    const event: RunEvent = { type: "message", runId: "run", at: "now", text: "same" };
    expect(mergeHistoryEvents([event], [event, event])).toEqual([event, event]);
    const live = {
      type: "acp",
      runId: "run",
      at: "now",
      size: 3,
      payload: { z: 1, a: { b: 2, a: 1 } },
    } as unknown as RunEvent;
    const disk = {
      at: "now",
      runId: "run",
      type: "acp",
      payload: { a: { a: 1, b: 2 }, z: 1 },
      size: 3,
    } as unknown as RunEvent;
    expect(mergeHistoryEvents([disk], [live, live])).toEqual([disk, live]);
  });
});
