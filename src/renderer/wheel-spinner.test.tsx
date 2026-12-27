import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ROOM, wheelShape } from "./piston-engine.js";
import { LoadingLine, WheelSpinner } from "./wheel-spinner.js";
import drawing from "./wheel-spinner.svg?raw";

it("draws the wheel of the loading artwork with longer teeth", () => {
  const { hub, rim } = wheelShape(0.25);
  const box = `${-ROOM} ${-ROOM} ${ROOM * 2} ${ROOM * 2}`;
  expect(drawing.trim()).toBe(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"><path d="${rim}"/><circle r="${hub}"/></svg>`,
  );
});

it("is decorative, and a loading line announces its words", () => {
  const wheel = renderToStaticMarkup(<WheelSpinner />);
  expect(wheel).toBe('<span class="wheel-spinner" aria-hidden="true"></span>');
  expect(renderToStaticMarkup(<LoadingLine description="Checking…" />)).toBe(
    `<div class="loading-line" aria-live="assertive">${wheel}<span>Checking…</span></div>`,
  );
});
