import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ApplicationClient } from "../bridge/index.js";
import { AgentEditor } from "./custom-agents.js";

it("keeps editor field labels independent of saved instruction text", () => {
  const html = renderToStaticMarkup(
    <AgentEditor
      api={{} as ApplicationClient}
      agent={{
        id: "a",
        revision: 1,
        archived: false,
        name: "Reviewer",
        instructions: "Act as Reviewer.",
      }}
      onClose={() => {}}
    />,
  );
  const nameId = /<label[^>]*for="([^"]+)"[^>]*>Name<\/label>/.exec(html)?.[1];
  const instructionsId = /<label[^>]*for="([^"]+)"[^>]*>Special instructions<\/label>/.exec(
    html,
  )?.[1];
  expect(nameId).toBeTruthy();
  expect(instructionsId).toBeTruthy();
  expect(html).toMatch(new RegExp(`<input[^>]*id="${nameId}"`));
  expect(html).toMatch(new RegExp(`<textarea[^>]*id="${instructionsId}"`));
  expect(html).toContain(">Act as Reviewer.</textarea>");
});
