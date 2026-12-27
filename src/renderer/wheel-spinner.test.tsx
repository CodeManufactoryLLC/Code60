import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HUB_RADIUS, RIM } from "./piston-engine.js";
import { LoadingLine, WheelSpinner } from "./wheel-spinner.js";
import drawing from "./wheel-spinner.svg?raw";

it("draws the wheel of the loading artwork", () => {
  expect(drawing).toContain(`<path d="${RIM}"/>`);
  expect(drawing).toContain(`<circle r="${HUB_RADIUS}"/>`);
});

it("is decorative, and a loading line announces its words", () => {
  const wheel = renderToStaticMarkup(<WheelSpinner />);
  expect(wheel).toBe('<span class="wheel-spinner" aria-hidden="true"></span>');
  expect(renderToStaticMarkup(<LoadingLine description="Checking…" />)).toBe(
    `<div class="loading-line" aria-live="assertive">${wheel}<span>Checking…</span></div>`,
  );
});
