import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ApplicationClient, CloneCode60Status } from "../bridge/index.js";
import { CODE60_REPOSITORY_URL } from "../bridge/index.js";
import { CloneCode60Controls, CloneCode60Page } from "./clone-code60.js";

const status = (state: CloneCode60Status["state"]): CloneCode60Status => ({
  state,
  repositoryUrl: CODE60_REPOSITORY_URL,
  destination: "/workspaces/code60",
  message: null,
  detail: null,
});
const controls = (value: CloneCode60Status | null, busy = false) =>
  renderToStaticMarkup(
    <CloneCode60Controls status={value} busy={busy} error="" onClone={() => {}} />,
  );

it("renders the contributor tool without offering a clone before status is known", () => {
  const html = renderToStaticMarkup(
    <CloneCode60Page api={{} as ApplicationClient} visible={true} />,
  );
  expect(html).toContain("Clone Code60");
  expect(html).toContain("Loading…");
  expect(html).not.toContain("<button");
  expect(html).not.toContain("Help");
  expect(html).not.toContain("Source:");
});

it("shows a green Done with a checkmark once cloned and no clone button or source line", () => {
  const html = controls(status("cloned"));
  expect(html).toMatch(/class="clone-code60-done"[^>]*>\s*<span>Done<\/span>\s*<svg/);
  expect(html).toContain("Destination:");
  expect(html).not.toContain("<button");
  expect(html).not.toContain("Cloned");
  expect(html).not.toContain("Source:");
  expect(html).not.toContain(CODE60_REPOSITORY_URL);
});

it("offers the clone button when ready and never shows Done while a clone is running", () => {
  expect(controls(status("ready"))).toContain("Clone Code60</button>");
  expect(controls(status("ready"))).not.toContain("Done");
  expect(controls(status("cloned"), true)).toContain("Cloning…");
  expect(controls(status("cloned"), true)).not.toContain("clone-code60-done");
});

it("shows Git's words for a failed clone beside the fixed message", () => {
  const html = controls({
    ...status("failed"),
    message: "Clone failed. Check network access to GitHub and try again.",
    detail: "git clone failed: fatal: unable to access <the remote>",
  });
  expect(html).toContain("Clone failed. Check network access to GitHub and try again.");
  expect(html).toContain("git clone failed: fatal: unable to access &lt;the remote&gt;");
  expect(controls({ ...status("failed"), message: "Clone was cancelled." })).not.toContain("<pre");
});
