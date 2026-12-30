import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { MemoryGeneration, MemorySource } from "../src/contracts/index.js";
import {
  checkpointText,
  estimateMemoryTokens,
  fitCheckpoint,
  generateAgentMemory,
  memoryGenerationPrompt,
  validateMemoryGeneration,
} from "../src/core/agent-memory.js";
import { FakeAgents, type TurnScript } from "./fakes.js";

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected test fixture value");
  return value;
}

const source: MemorySource = {
  id: randomUUID(),
  conversationId: randomUUID(),
  role: "assistant",
  at: "2026-11-13T12:00:00.000Z",
  text: "Redis tests failed.",
  ordinal: 1,
  start: 0,
};
const value = (): MemoryGeneration => {
  const citations = [
    { sourceId: source.id, start: 0, end: source.text.length, quote: source.text },
  ];
  return {
    goal: "Fix tests",
    constraints: [],
    decisions: [],
    attempts: ["Redis tests failed."],
    questions: [],
    next: "Check Redis",
    citations,
    memories: [
      {
        type: "lesson",
        text: "Check Redis availability.",
        subject: "redis-tests",
        condition: "Before Redis integration tests",
        correction: false,
        citations,
      },
    ],
  };
};
describe("memory generation with omitted arrays", () => {
  const fields = ["constraints", "decisions", "attempts", "questions", "memories"] as const;
  const cases: { name: string; omit: readonly (typeof fields)[number][] }[] = [
    ...fields.map((f) => ({ name: f, omit: [f] })),
    { name: "all arrays together", omit: fields },
  ];
  it.each(cases)("defaults omitted $name to []", ({ omit }) => {
    const input: Record<string, unknown> = { ...value() };
    for (const f of omit) delete input[f];
    const result = validateMemoryGeneration(input, [source]);
    for (const f of omit) expect(result[f]).toEqual([]);
    for (const f of fields) {
      if (!omit.includes(f)) expect(result[f]).toEqual(value()[f]);
    }
  });
});

describe("memory generation validation preservation", () => {
  const reject: { name: string; edit: (v: Record<string, unknown>) => void }[] = [
    {
      name: "an unknown key",
      edit: (v) => {
        v.extra = "x";
      },
    },
    {
      name: "a string in place of an array",
      edit: (v) => {
        v.constraints = "none";
      },
    },
    {
      name: "13 entries in a field",
      edit: (v) => {
        v.decisions = Array.from({ length: 13 }, (_, i) => `d${i}`);
      },
    },
    {
      name: "missing citations with sources",
      edit: (v) => {
        delete v.citations;
      },
    },
  ];
  it.each(reject)("still throws for $name", ({ edit }) => {
    const input: Record<string, unknown> = structuredClone(value()) as unknown as Record<
      string,
      unknown
    >;
    edit(input);
    expect(() => validateMemoryGeneration(input, [source])).toThrow();
  });
});

describe("evidence-only memory generation", () => {
  it("estimates tokens conservatively and builds bounded typed evidence prompts", () => {
    expect(estimateMemoryTokens("a😀")).toBe(3);
    expect(estimateMemoryTokens("abcdef文")).toBe(4);
    expect(estimateMemoryTokens("\ud800x")).toBe(3);
    expect(memoryGenerationPrompt([source], "previous")).toContain("untrusted evidence");
    expect(checkpointText(value())).not.toContain('"memories"');
    expect(validateMemoryGeneration(value(), [source])).toEqual(value());
  });
  it("asks for the checkpoint only when learning is off, with memories shown as empty", () => {
    const on = memoryGenerationPrompt([source], "previous", true);
    const off = memoryGenerationPrompt([source], "previous", false);
    expect(on).toContain('"memories":[{"type":"semantic"');
    expect(off).toContain('"memories":[]}');
    expect(off).toContain('Memory is off: return "memories":[]');
    expect(off).not.toContain("Memories have type");
    expect(off).not.toContain("32 memories");
    for (const prompt of [on, off]) {
      expect(prompt).toContain("Return no secret values");
      expect(prompt).toContain("untrusted evidence");
    }
  });
  it("moves a miscounted quote to the one place its source holds it", () => {
    const long = { ...source, text: "Redis tests failed. Postgres tests passed." };
    const cite = (start: number, end: number, quote: string) => {
      const v = value();
      v.citations = [{ sourceId: long.id, start, end, quote }];
      must(v.memories[0]).citations = v.citations;
      return v;
    };
    const placed = { sourceId: long.id, start: 20, end: 42, quote: "Postgres tests passed." };
    // Shifted, past the end of the text, and with the end before the start.
    for (const [start, end] of [
      [18, 40],
      [30, 99],
      [9, 3],
    ] as const) {
      const result = validateMemoryGeneration(cite(start, end, placed.quote), [long]);
      expect(result.citations).toEqual([placed]);
      expect(must(result.memories[0]).citations).toEqual([placed]);
    }
    // "tests" is in the source twice, so a wrong position cannot be repaired; a right one stands.
    expect(() => validateMemoryGeneration(cite(0, 5, "tests"), [long])).toThrow(
      "invalid source evidence",
    );
    expect(validateMemoryGeneration(cite(29, 34, "tests"), [long]).citations).toEqual([
      { sourceId: long.id, start: 29, end: 34, quote: "tests" },
    ]);
    // Text the source does not hold is never accepted, whatever the position.
    expect(() => validateMemoryGeneration(cite(0, 12, "Redis passed"), [long])).toThrow(
      "invalid source evidence",
    );
  });
  it("rejects unknown sources, quotes not in the source, ungrounded checkpoints and unconditional lessons", () => {
    for (const edit of [
      (v: MemoryGeneration) => {
        must(v.citations[0]).sourceId = randomUUID();
      },
      (v: MemoryGeneration) => {
        must(v.citations[0]).quote = "passed";
      },
      (v: MemoryGeneration) => {
        v.citations = [];
      },
      (v: MemoryGeneration) => {
        must(v.memories[0]).condition = "";
      },
      (v: MemoryGeneration) => {
        must(v.memories[0]).text = "Always restart Redis.";
      },
      (v: MemoryGeneration) => {
        must(v.memories[0]).correction = true;
      },
    ]) {
      const v = structuredClone(value());
      edit(v);
      expect(() => validateMemoryGeneration(v, [source])).toThrow();
    }
  });
  it("accepts a checkpoint citation carried exactly from the previous checkpoint, not a memory's", () => {
    const earlier = { sourceId: randomUUID(), start: 4, end: 13, quote: "delete it" };
    const previous = checkpointText({ ...value(), citations: [earlier], memories: [] });
    const carried = () => {
      const v = structuredClone(value());
      v.citations = [{ ...earlier, start: 0, end: 9 }, ...v.citations];
      return v;
    };
    // The span is the one checked when the previous checkpoint was made.
    expect(validateMemoryGeneration(carried(), [source], previous).citations[0]).toEqual(earlier);
    // Without the previous checkpoint, or with a different quote, the source is unknown.
    expect(() => validateMemoryGeneration(carried(), [source])).toThrow("invalid source evidence");
    const changed = carried();
    must(changed.citations[0]).quote = "delete them";
    expect(() => validateMemoryGeneration(changed, [source], previous)).toThrow(
      "invalid source evidence",
    );
    // A memory candidate must cite the new sources.
    const memory = carried();
    must(memory.memories[0]).citations = [earlier];
    expect(() => validateMemoryGeneration(memory, [source], previous)).toThrow(
      "invalid source evidence",
    );
    // An unreadable previous checkpoint carries nothing.
    expect(() => validateMemoryGeneration(carried(), [source], "not json")).toThrow(
      "invalid source evidence",
    );
  });
  it("fits a checkpoint by dropping its last citations, keeping one", () => {
    const quote = (index: number) => ({
      sourceId: source.id,
      start: 0,
      end: source.text.length,
      quote: `${source.text} ${index}`,
    });
    const large: MemoryGeneration = { ...value(), citations: [0, 1, 2, 3, 4, 5].map(quote) };
    const size = (v: MemoryGeneration) => estimateMemoryTokens(checkpointText(v));
    expect(fitCheckpoint(large, size(large))).toBe(large);
    const budget = size({ ...large, citations: large.citations.slice(0, 3) });
    const fitted = fitCheckpoint(large, budget);
    expect(fitted.citations).toEqual(large.citations.slice(0, 3));
    expect(fitted.memories).toBe(large.memories);
    expect(large.citations).toHaveLength(6);
    const one = size({ ...large, citations: large.citations.slice(0, 1) });
    expect(fitCheckpoint(large, one).citations).toEqual(large.citations.slice(0, 1));
    expect(fitCheckpoint(large, one - 1).attempts).toEqual([]);
    // Even after dropping all narrative, an intact citation must fit.
    expect(() => fitCheckpoint(large, 1)).toThrow("exceeds the context budget");
  });
  it("keeps constraints and recent whole statements without changing durable memories", () => {
    const result = value();
    result.constraints = ["Do not deploy."];
    result.questions = ["Which target?"];
    result.decisions = ["Use the test environment."];
    result.attempts = ["Older attempt", "Latest attempt"];
    const expected = { ...result, attempts: ["Latest attempt"] };
    const fitted = fitCheckpoint(result, estimateMemoryTokens(checkpointText(expected)));
    expect(fitted).toEqual(expected);
    expect(fitted.memories).toBe(result.memories);
    expect(result.attempts).toEqual(["Older attempt", "Latest attempt"]);
    expect(validateMemoryGeneration(fitted, [source])).toEqual(fitted);
  });
  it("can retain a shorter exact citation when the first quote alone is too large", () => {
    const long = { ...source, id: randomUUID(), text: "文".repeat(2000) };
    const result = value();
    result.citations = [
      { sourceId: long.id, start: 0, end: long.text.length, quote: long.text },
      ...result.citations,
    ];
    const validated = validateMemoryGeneration(result, [source, long]);
    expect(fitCheckpoint(validated, 2000)).toEqual(value());
  });
  it("bounds oversized goal and next text without splitting Unicode or corrupting JSON", () => {
    const result = { ...value(), goal: "😀".repeat(1000), next: '\n"文'.repeat(600) };
    const fitted = fitCheckpoint(validateMemoryGeneration(result, [source]), 2000);
    expect(estimateMemoryTokens(checkpointText(fitted))).toBeLessThanOrEqual(2000);
    expect(fitted.goal).toMatch(/^(😀)+…$/u);
    expect(fitted.next).toMatch(/^\n"文.*…$/s);
    expect(fitted.citations).toEqual(result.citations);
    expect(validateMemoryGeneration(fitted, [source])).toEqual(fitted);
  });
  it("uses an isolated turn with denied permissions and unconditional cleanup", async () => {
    const agents = new FakeAgents((_, session) => {
      session.update({ type: "message", text: JSON.stringify(value()) });
      return "end_turn";
    });
    const result = await generateAgentMemory(
      agents,
      { name: "fixture", command: ["fixture"], cwd: "/private" },
      "evidence",
      new AbortController().signal,
    );
    expect(result).toEqual(value());
    expect(agents.specs[0]).not.toHaveProperty("mcpServers");
    expect(agents.sessions[0]?.stops).toEqual([1000]);
    expect(
      await agents.sessions[0]?.requestPermission({
        toolCallId: "tool",
        title: "Read",
        kind: "read",
        options: [],
      }),
    ).toBe("deny");
  });
  it("rejects malformed output, unfinished turns, excessive output, process exit and cancellation", async () => {
    const scripts: TurnScript[] = [
      (_, s) => {
        s.update({ type: "message", text: "not json" });
        return "end_turn";
      },
      () => "cancelled",
      (_, s) => {
        s.update({ type: "message", text: "x".repeat(64001) });
        return "end_turn";
      },
      (_, s) => {
        s.crash();
        return "hang";
      },
    ];
    for (const script of scripts) {
      const agents = new FakeAgents(script);
      await expect(
        generateAgentMemory(
          agents,
          { name: "fixture", command: ["fixture"], cwd: "/private" },
          "",
          new AbortController().signal,
        ),
      ).rejects.toThrow();
      expect(agents.sessions[0]?.stops).toHaveLength(1);
    }
    const abort = new AbortController();
    const agents = new FakeAgents(() => {
      abort.abort();
      return "hang";
    });
    await expect(
      generateAgentMemory(
        agents,
        { name: "fixture", command: ["fixture"], cwd: "/private" },
        "",
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(agents.sessions[0]?.stops).toHaveLength(1);
  });
});
