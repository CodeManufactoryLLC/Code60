import { describe, expect, it, vi } from "vitest";
import { APPLICATION_CAPABILITIES, type MemoryRecord } from "../bridge/index.js";
import { globalEvidence } from "./host-search.js";

const memory = (extra: Partial<MemoryRecord> = {}): MemoryRecord =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    subject: "Gateway restarts",
    text: "Restart the gateway after changing providers",
    condition: "",
    scope: "project",
    pinned: false,
    updatedAt: "2026-02-01T00:00:00.000Z",
    ...extra,
  }) as MemoryRecord;

describe("Search help and memory evidence", () => {
  it("adds every shipped capability as help and each memory with its scope", async () => {
    const add = vi.fn();
    const issue = vi.fn();
    const memories = vi.fn(async () => [
      memory(),
      memory({ id: "2", scope: "global", pinned: true, condition: "On macOS" }),
    ]);
    await globalEvidence(memories)("gateway", new AbortController().signal, add, issue);
    const help = add.mock.calls.map(([source]) => source).filter((s) => s.kind === "help");
    expect(help).toHaveLength(
      APPLICATION_CAPABILITIES.filter((c) => c.status !== "placeholder").length,
    );
    expect(help.find((s) => s.id === "help:search")).toMatchObject({
      title: "Search",
      label: "Sidebar → Search (also Home → Search)",
      text: expect.stringContaining("Where: Sidebar → Search"),
    });
    const saved = add.mock.calls.map(([source]) => source).filter((s) => s.kind === "memory");
    expect(saved).toEqual([
      expect.objectContaining({
        id: `memory:${memory().id}`,
        title: "Gateway restarts",
        text: "Restart the gateway after changing providers",
        label: "Project memory",
      }),
      expect.objectContaining({
        text: "Restart the gateway after changing providers\n\nWhen: On macOS",
        label: "Global memory, pinned",
      }),
    ]);
    expect(memories).toHaveBeenCalledWith("gateway");
    expect(issue).not.toHaveBeenCalled();
  });

  it("keeps help when memories fail, and stops when the search is cancelled", async () => {
    const add = vi.fn();
    const issue = vi.fn();
    await globalEvidence(async () => {
      throw new Error("sidecar down");
    })("gateway", new AbortController().signal, add, issue);
    expect(issue).toHaveBeenCalledWith("Memories could not be searched");
    expect(add).toHaveBeenCalled();
    const abort = new AbortController();
    abort.abort(new Error("Search cancelled"));
    await expect(
      globalEvidence(async () => {
        throw new Error("sidecar down");
      })("gateway", abort.signal, () => {}, issue),
    ).rejects.toThrow("Search cancelled");
  });
});
