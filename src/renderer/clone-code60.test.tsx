import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ApplicationClient } from "../bridge/index.js";
import { CloneCode60Page } from "./clone-code60.js";

it("renders the contributor tool without offering a clone before status is known", () => {
  const html = renderToStaticMarkup(
    <CloneCode60Page api={{} as ApplicationClient} visible={true} />,
  );
  expect(html).toContain("Clone Code60");
  expect(html).toContain("Loading…");
  expect(html).toContain("never overwrites an existing folder");
  expect(html).not.toContain("<button");
});
