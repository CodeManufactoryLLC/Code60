import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { AGENT_PLAN_LIMITS } from "../contracts/index.js";
import { mapUpdate } from "./acp-client.js";

const plan = (entries: unknown): SessionUpdate =>
  ({ sessionUpdate: "plan", entries }) as SessionUpdate;
const entry = (content: string, status = "pending", priority = "medium") => ({
  content,
  status,
  priority,
});

describe("agent plans", () => {
  it("maps a plan to a typed update with each entry's content, priority and status", () => {
    expect(
      mapUpdate(
        plan([entry("Read the issue", "completed", "high"), entry("Write tests", "in_progress")]),
        new Map(),
      ),
    ).toEqual({
      type: "plan",
      entries: [
        { content: "Read the issue", priority: "high", status: "completed" },
        { content: "Write tests", priority: "medium", status: "in_progress" },
      ],
    });
  });

  it("replaces the whole plan on every update and clears it with an empty list", () => {
    const calls = new Map();
    mapUpdate(plan([entry("One"), entry("Two"), entry("Three")]), calls);
    // Nothing of the earlier plan is merged into the next one.
    expect(mapUpdate(plan([entry("Two", "completed")]), calls)).toEqual({
      type: "plan",
      entries: [{ content: "Two", priority: "medium", status: "completed" }],
    });
    expect(mapUpdate(plan([]), calls)).toEqual({ type: "plan", entries: [] });
  });

  it("drops an update without an entry list and skips entries without text", () => {
    expect(mapUpdate({ sessionUpdate: "plan" } as SessionUpdate, new Map())).toBeUndefined();
    expect(mapUpdate(plan("Read the issue"), new Map())).toBeUndefined();
    expect(mapUpdate(plan({ 0: entry("x") }), new Map())).toBeUndefined();
    expect(
      mapUpdate(
        plan([null, 7, "text", {}, { content: 42 }, entry("   "), entry("  Kept  ")]),
        new Map(),
      ),
    ).toEqual({
      type: "plan",
      entries: [{ content: "Kept", priority: "medium", status: "pending" }],
    });
  });

  it("reads unknown priorities and statuses as medium and pending", () => {
    expect(mapUpdate(plan([entry("Ship", "blocked", "urgent")]), new Map())).toEqual({
      type: "plan",
      entries: [{ content: "Ship", priority: "medium", status: "pending" }],
    });
    expect(mapUpdate(plan([{ content: "Bare" }]), new Map())).toEqual({
      type: "plan",
      entries: [{ content: "Bare", priority: "medium", status: "pending" }],
    });
  });

  it("caps the entry count and clips each entry, counting what was left out", () => {
    const many = Array.from({ length: AGENT_PLAN_LIMITS.entries + 3 }, (_, n) => entry(`${n}`));
    const mapped = mapUpdate(plan([...many, entry("  ")]), new Map());
    if (mapped?.type !== "plan") throw new Error("expected a plan");
    expect(mapped.entries).toHaveLength(AGENT_PLAN_LIMITS.entries);
    expect(mapped.entries.at(-1)?.content).toBe(String(AGENT_PLAN_LIMITS.entries - 1));
    // An entry without text is skipped, not counted.
    expect(mapped.omitted).toBe(3);

    // A clip never leaves half of a surrogate pair.
    const long = `${"a".repeat(AGENT_PLAN_LIMITS.content - 1)}😀 and more`;
    const clipped = mapUpdate(plan([entry(long)]), new Map());
    if (clipped?.type !== "plan") throw new Error("expected a plan");
    expect(clipped.entries[0]?.content).toBe("a".repeat(AGENT_PLAN_LIMITS.content - 1));
    expect(clipped).not.toHaveProperty("omitted");
  });

  it("keeps markup as literal text", () => {
    const markup = "<img src=x onerror=alert(1)> [link](javascript:alert(1)) **bold**";
    expect(mapUpdate(plan([entry(markup)]), new Map())).toMatchObject({
      type: "plan",
      entries: [{ content: markup }],
    });
  });
});
