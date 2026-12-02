import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ContainerPreviewView, previewStateFrom } from "./container-preview.js";

it("maps gateway failures to page states", () => {
  expect(previewStateFrom(new Error("Container preview is unavailable."))).toEqual({
    kind: "unavailable",
  });
  expect(previewStateFrom(new Error("boom")).kind).toBe("error");
  expect(previewStateFrom("boom").kind).toBe("error");
});

const view = (state: Parameters<typeof ContainerPreviewView>[0]["state"]) =>
  renderToStaticMarkup(<ContainerPreviewView state={state} onRefresh={() => {}} />);

const ports = [
  { port: 3000, url: "http://3000.localhost:6060/" },
  { port: 5173, url: "http://5173.localhost:6060/" },
];

it("lists each port as a plain link that opens in its own tab", () => {
  const html = view({ kind: "ready", ports });
  expect(html).toContain("Container Preview");
  for (const { port, url } of ports) {
    expect(html).toContain(`Port ${port}`);
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain(`aria-label="Open preview of port ${port}"`);
  }
  expect(html.match(/target="_blank"/g)).toHaveLength(2);
  expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(2);
  expect(html).toContain("Refresh");
});

it("has no Help section", () => {
  const html = view({ kind: "ready", ports });
  expect(html).not.toContain("Help");
  expect(html).not.toContain("no sign-in is needed");
});

it("explains the empty, loading, unavailable and error states", () => {
  expect(view({ kind: "ready", ports: [] })).toContain("No web servers are listening");
  expect(view({ kind: "loading" })).toContain("Loading");
  const unavailable = view({ kind: "unavailable" });
  expect(unavailable).toContain("Not available");
  expect(unavailable).not.toContain("Refresh");
  const failed = view({ kind: "error", message: "Could not read container ports. Retry." });
  expect(failed).toContain('role="alert"');
  expect(failed).toContain("Refresh");
});
