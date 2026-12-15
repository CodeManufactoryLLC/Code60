import { describe, expect, it } from "vitest";
import { mergeJsonText } from "./json-merge.js";

const doc = (value: unknown, indent: number | string = 2) =>
  `${JSON.stringify(value, null, indent)}\n`;

describe("mergeJsonText", () => {
  it("merges different keys and keeps values both sides changed the same way", () => {
    expect(
      mergeJsonText(
        doc({ date: "1", a: 1, b: 2 }),
        doc({ date: "2", a: 10, b: 2 }),
        doc({ date: "2", a: 1, b: 20, c: 3 }),
      ),
    ).toBe(doc({ date: "2", a: 10, b: 20, c: 3 }));
  });

  it("refuses one value changed two ways, and a removal against an edit", () => {
    expect(mergeJsonText(doc({ a: 1 }), doc({ a: 2 }), doc({ a: 3 }))).toBeUndefined();
    expect(mergeJsonText(doc({ a: 1, b: 1 }), doc({ b: 1 }), doc({ a: 2, b: 1 }))).toBeUndefined();
    expect(
      mergeJsonText(doc([{ id: "x", n: 1 }]), doc([]), doc([{ id: "x", n: 2 }])),
    ).toBeUndefined();
  });

  it("applies removals from either side", () => {
    expect(mergeJsonText(doc({ a: 1, b: 1 }), doc({ b: 1 }), doc({ a: 1, b: 2 }))).toBe(
      doc({ b: 2 }),
    );
    expect(
      mergeJsonText(
        doc([{ id: "x" }, { id: "y", n: 1 }]),
        doc([{ id: "x" }, { id: "y", n: 2 }]),
        doc([{ id: "y", n: 1 }]),
      ),
    ).toBe(doc([{ id: "y", n: 2 }]));
  });

  it("matches array entries by id or path and places added entries after their neighbour", () => {
    expect(
      mergeJsonText(
        doc({ docs: [{ id: "a", n: 1 }, { id: "c" }] }),
        doc({ docs: [{ id: "a", n: 2 }, { id: "c" }, { id: "d" }] }),
        doc({ docs: [{ id: "a", n: 1 }, { id: "b" }, { id: "c" }] }),
      ),
    ).toBe(doc({ docs: [{ id: "a", n: 2 }, { id: "b" }, { id: "c" }, { id: "d" }] }));
    expect(
      mergeJsonText(
        doc([{ path: "x", n: 1 }]),
        doc([{ path: "w" }, { path: "x", n: 1 }]),
        doc([{ path: "v" }, { path: "x", n: 2 }]),
      ),
    ).toBe(doc([{ path: "v" }, { path: "w" }, { path: "x", n: 2 }]));
  });

  it("refuses arrays without a unique identity on every entry", () => {
    expect(mergeJsonText(doc([1, 2]), doc([1, 3]), doc([0, 2]))).toBeUndefined();
    expect(
      mergeJsonText(
        doc([{ id: "a" }, { id: "a" }]),
        doc([{ id: "a", n: 1 }, { id: "a" }]),
        doc([{ id: "a" }, { id: "a", n: 2 }]),
      ),
    ).toBeUndefined();
  });

  it("keeps a __proto__ key as data", () => {
    const merged = mergeJsonText(
      '{\n  "__proto__": {\n    "a": 1\n  },\n  "b": 1\n}\n',
      '{\n  "__proto__": {\n    "a": 2\n  },\n  "b": 1\n}\n',
      '{\n  "__proto__": {\n    "a": 1\n  },\n  "b": 2\n}\n',
    );
    expect(merged).toBe('{\n  "__proto__": {\n    "a": 2\n  },\n  "b": 2\n}\n');
    expect(Object.getPrototypeOf(JSON.parse(merged as string))).toBe(Object.prototype);
  });

  it("never reformats: it refuses text JSON.stringify would not write the same way", () => {
    const base = doc({ a: 1, b: 1 });
    expect(mergeJsonText(base, '{ "a": 2, "b": 1 }\n', doc({ a: 1, b: 2 }))).toBeUndefined();
    expect(mergeJsonText(base, doc({ a: 2, b: 1 }), doc({ a: 1, b: 2 }, 4))).toBeUndefined();
    expect(mergeJsonText(base, doc({ a: 2, b: 1 }), JSON.stringify({ a: 1, b: 2 }, null, 2))).toBe(
      undefined,
    );
    expect(mergeJsonText(base, doc({ a: 2, b: 1 }).replace(/\n/g, "\r\n"), base)).toBeUndefined();
    // Tabs are fine when both sides use them.
    expect(mergeJsonText(base, doc({ a: 2, b: 1 }, "\t"), doc({ a: 1, b: 2 }, "\t"))).toBe(
      doc({ a: 2, b: 2 }, "\t"),
    );
  });

  it("refuses invalid, oversized and wholly removed documents", () => {
    expect(mergeJsonText("{", doc({ a: 2 }), doc({ a: 3 }))).toBeUndefined();
    expect(mergeJsonText(doc({ a: 1 }), "nope", doc({ a: 3 }))).toBeUndefined();
    const large = doc({ text: "x".repeat(8 * 1024 * 1024) });
    expect(mergeJsonText(large, doc({ a: 1 }), doc({ b: 1 }))).toBeUndefined();
    // Two objects replacing a value of another kind conflict.
    expect(mergeJsonText(doc(null), doc({ a: 1 }), doc({ b: 1 }))).toBeUndefined();
    expect(mergeJsonText(doc([]), doc({ a: 1 }), doc({ b: 1 }))).toBeUndefined();
  });

  it("merges an object both sides added under the same new key", () => {
    expect(mergeJsonText(doc({}), doc({ x: { a: 1 } }), doc({ x: { b: 1 } }))).toBe(
      doc({ x: { a: 1, b: 1 } }),
    );
  });
});
