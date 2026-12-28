import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { LoadingLine } from "./loading-line.js";

it("shows what is loading with the spotlight on its words, no wheel, and announces them once", () => {
  // The line itself is the live region: its words are read when it appears, and the spotlight is
  // paint only, so nothing is read again while it repeats.
  expect(renderToStaticMarkup(<LoadingLine description="Checking…" />)).toBe(
    '<div class="loading-line" aria-live="assertive"><span data-spotlight="own">Checking…</span></div>',
  );
});
