import { describe, expect, it } from "vitest";
import { checkedVector, chunkText, topMatches } from "./embedding.js";

describe("shared chunking and ranking", () => {
  it("covers large trailing whitespace without retrying every suffix", () => {
    const text = `${"word ".repeat(600)}${" ".repeat(1_000_000)}`;
    const count = (s: string) => s.trim().split(/\s+/).filter(Boolean).length + 2;
    const started = performance.now();
    const spans = chunkText(text, count);
    expect(spans.at(-1)?.end).toBe(text.length);
    expect(spans[0]?.start).toBe(0);
    for (const span of spans)
      expect(count(text.slice(span.start, span.end))).toBeLessThanOrEqual(512);
    expect(performance.now() - started).toBeLessThan(1000);
    const bytes = (value: string) => value.length + 2;
    const compact = `${"word ".repeat(120)}${" ".repeat(20000)}`;
    const bounded = chunkText(compact, bytes);
    expect(bounded.at(-1)?.end).toBe(compact.length);
    for (const span of bounded)
      expect(bytes(compact.slice(span.start, span.end))).toBeLessThanOrEqual(512);
  });
  it("covers exact source spans, special tokens and overlapping words", () => {
    const text = `${"alpha beta gamma delta ".repeat(200)}  `;
    const count = (s: string) => s.trim().split(/\s+/).filter(Boolean).length + 2;
    const spans = chunkText(text, count, 32, 4);
    const covered = new Set<number>();
    for (const span of spans) {
      expect(count(text.slice(span.start, span.end))).toBeLessThanOrEqual(32);
      for (let n = span.start; n < span.end; n++) covered.add(n);
    }
    expect(covered.size).toBe(text.length);
    expect(spans[1]?.start).toBeLessThan(spans[0]?.end ?? 0);
    expect(chunkText(" \n ", count)).toEqual([]);
    expect(chunkText("hi", count)).toEqual([{ start: 0, end: 2 }]);
  });

  it("splits long Unicode runs without truncation or broken surrogate pairs", () => {
    const text = "😀".repeat(2000);
    const count = (s: string) => [...s].length + 2;
    const spans = chunkText(text, count, 32, 4);
    expect(spans[0]?.start).toBe(0);
    expect(spans.at(-1)?.end).toBe(text.length);
    expect(spans[1]?.start).toBeLessThan(spans[0]?.end ?? 0);
    for (let i = 1; i < spans.length; i++)
      expect(spans[i]?.start).toBeLessThanOrEqual(spans[i - 1]?.end ?? 0);
    for (const span of spans)
      expect(count(text.slice(span.start, span.end))).toBeLessThanOrEqual(32);
    expect(() => chunkText("long", count, 2)).toThrow();
    expect(() => chunkText("😀😀", count, 2.5)).toThrow();
  });

  it("ranks cosine similarities with stable ties and rejects invalid vectors", () => {
    expect(
      topMatches(new Float32Array([1, 0]), new Float32Array([1, 0, 0, 1, 1, 0]), 2, 2),
    ).toEqual([
      { index: 0, score: 1 },
      { index: 2, score: 1 },
    ]);
    for (const vector of [
      undefined,
      new Float32Array([NaN, 0]),
      new Float32Array([0, 0]),
      new Float32Array([1]),
    ])
      expect(() => checkedVector(vector, 2)).toThrow();
    expect(() => topMatches(new Float32Array([1]), new Float32Array(), 2, 1)).toThrow();
  });
});
