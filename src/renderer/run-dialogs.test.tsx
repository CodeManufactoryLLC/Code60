import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Snapshot } from "../bridge/index.js";
import { NewRun } from "./run-dialogs.js";

it("names an unavailable provider once, in one short line", () => {
  const snapshot = {
    agents: ["claude"],
    defaultAgent: "codex",
    configurations: [],
  } as unknown as Snapshot;
  const html = renderToStaticMarkup(
    <NewRun
      snapshot={snapshot}
      busy={false}
      error=""
      onClose={() => {}}
      onStart={async () => {}}
      initial={{ agents: ["codex", "codex"], allow: [], allowAll: false }}
    />,
  );
  expect(html).toContain("Unavailable: codex<");
  expect(html).not.toContain("Choose available providers");
});
