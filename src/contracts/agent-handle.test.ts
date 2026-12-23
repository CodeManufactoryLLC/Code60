import { describe, expect, it } from "vitest";
import {
  AGENT_HANDLE_ADJECTIVES,
  AGENT_HANDLE_ANIMALS,
  AGENT_HANDLE_COLORS,
  AGENT_HANDLE_COMBO_COUNT,
  type AgentHandle,
  agentHandleSchema,
  generateAgentHandle,
} from "./agent-handle.js";

describe("agent-handle", () => {
  it("defines the exact word lists and total combo count", () => {
    expect(new Set(AGENT_HANDLE_ADJECTIVES).size).toBe(64);
    expect(new Set(AGENT_HANDLE_ANIMALS).size).toBe(17);
    expect(new Set(AGENT_HANDLE_COLORS).size).toBe(9);
    expect(AGENT_HANDLE_COMBO_COUNT).toBe(64 * 17 * 9);
  });

  it("validates handles with and without numeric suffixes and hyphenated animals", () => {
    expect(
      agentHandleSchema.safeParse({
        name: "humble-dragonfly",
        animal: "dragonfly",
        color: "red",
      }).success,
    ).toBe(true);
    expect(
      agentHandleSchema.safeParse({
        name: "humble-dragonfly-2",
        animal: "dragonfly",
        color: "red",
      }).success,
    ).toBe(true);
    expect(
      agentHandleSchema.safeParse({
        name: "calm-polar-bear-12",
        animal: "polar-bear",
        color: "blue",
      }).success,
    ).toBe(true);
    expect(
      agentHandleSchema.safeParse({
        name: "humble-dragonfly-1",
        animal: "dragonfly",
        color: "red",
      }).success,
    ).toBe(false);
    expect(
      agentHandleSchema.safeParse({
        name: "humble-dragonfly",
        animal: "cat",
        color: "red",
      }).success,
    ).toBe(false);
  });

  it("picks an unused combination when collisions occur", () => {
    const used: AgentHandle[] = [];
    for (const adjective of AGENT_HANDLE_ADJECTIVES) {
      for (const animal of AGENT_HANDLE_ANIMALS) {
        for (const color of AGENT_HANDLE_COLORS) {
          if (adjective === "humble" && animal === "dragonfly" && color === "red") continue;
          used.push({ name: `${adjective}-${animal}`, animal, color });
        }
      }
    }
    const next = generateAgentHandle(used, () => 0);
    expect(next).toEqual({
      name: "humble-dragonfly",
      animal: "dragonfly",
      color: "red",
    });
  });

  it("appends -2 and -3 when every combination is already used", () => {
    const used: AgentHandle[] = [];
    for (const adjective of AGENT_HANDLE_ADJECTIVES) {
      for (const animal of AGENT_HANDLE_ANIMALS) {
        for (const color of AGENT_HANDLE_COLORS) {
          used.push({ name: `${adjective}-${animal}`, animal, color });
        }
      }
    }

    const second = generateAgentHandle(used, () => 0);
    expect(second).toEqual({
      name: `${AGENT_HANDLE_ADJECTIVES[0]}-${AGENT_HANDLE_ANIMALS[0]}-2`,
      animal: AGENT_HANDLE_ANIMALS[0],
      color: AGENT_HANDLE_COLORS[0],
    });

    // When all combos are at count 2, the next one rolls over to -3.
    const usedTwice: AgentHandle[] = [
      ...used,
      ...used.map((entry) => ({ ...entry, name: `${entry.name}-2` })),
    ];
    const third = generateAgentHandle(usedTwice, () => 0);
    expect(third).toEqual({
      name: `${AGENT_HANDLE_ADJECTIVES[0]}-${AGENT_HANDLE_ANIMALS[0]}-3`,
      animal: AGENT_HANDLE_ANIMALS[0],
      color: AGENT_HANDLE_COLORS[0],
    });
  });
});
