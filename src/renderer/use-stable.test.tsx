import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { sameJson, useStable } from "./use-stable.js";

it("says two values are the same when they are one value or serialize alike", () => {
  const value = { a: [1, 2] };
  expect(sameJson(value, value)).toBe(true);
  expect(sameJson({ a: [1, 2] }, { a: [1, 2] })).toBe(true);
  expect(sameJson({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
});

const first = { id: 1 };
let seen: unknown;
function Probe() {
  seen = useStable(first, (a, b) => a.id === b.id);
  return null;
}

it("gives back the value it is first given", () => {
  renderToStaticMarkup(createElement(Probe));
  expect(seen).toBe(first);
});
