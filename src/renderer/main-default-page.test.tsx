import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MainDefaultPage } from "./main-default-page.js";

it("shows Code60 with the application version beneath it, and nothing else", () => {
  const html = renderToStaticMarkup(<MainDefaultPage version="1.0.0-alpha.25" />);
  expect(html).toBe(
    '<section class="main-default-page" aria-label="No tab open">' +
      '<div class="main-default-lockup"><p class="main-default-title">Code60</p>' +
      '<p class="main-default-version">1.0.0-alpha.25</p></div></section>',
  );
});

it("leaves the version out until the backend reports it", () => {
  const html = renderToStaticMarkup(<MainDefaultPage version={undefined} />);
  expect(html).toContain("Code60");
  expect(html).not.toContain("main-default-version");
});
