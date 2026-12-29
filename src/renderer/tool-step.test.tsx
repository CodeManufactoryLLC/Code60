import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { RunEvent } from "../core/index.js";
import { ChatSteps } from "./chat-steps.js";
import { ToolFiles, toolFile } from "./tool-step.js";
import { transcript } from "./transcript.js";

it("resolves only unambiguous project or worker paths", () => {
  const roots = { project: "/projects/a", worktree: "/projects/a/tasks/w" };
  for (const path of [
    "/projects/ab/x",
    "../a",
    "a/../b",
    "http://example.com",
    "\\\\server\\file",
    "a//b",
    "file\u0000",
    "file:stream",
    "C:\\other\\x",
  ])
    expect(toolFile(path, roots)).toBeNull();
  expect(toolFile("a/b", roots)).toEqual({ path: "a/b", root: roots.worktree });
  expect(toolFile(roots.worktree + "/file", roots)).toEqual({ path: "file", root: roots.worktree });
  expect(toolFile(roots.project + "/file", roots)).toEqual({ path: "file" });
  expect(toolFile("C:\\src\\a.ts", { project: "C:\\src" })).toEqual({ path: "a.ts" });
});

it("uses the latest display fields, defers content and leaves external paths plain", () => {
  const event = {
    type: "toolCall",
    runId: "r",
    at: "now",
    toolCallId: "t",
    kind: "edit",
    title: "Edit",
    status: "completed",
  } as const;
  const locations = [{ path: "a.ts", line: 9 }, { path: "/other" }];
  const view = (events: RunEvent[]) =>
    renderToStaticMarkup(
      <ToolFiles value={{ project: "/repo", open: vi.fn() }}>
        <ChatSteps steps={transcript(events)} id="s" expanded onToggle={vi.fn()} />
      </ToolFiles>,
    );
  const start = { ...event, output: { text: "private output" } };
  const html = view([start]);
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain("private output");
  const end = view([start, { ...event, locations }]);
  expect(end).not.toContain('aria-expanded="false"');
  expect(end).toContain('href="#chat-sidecar"');
  expect(end).toContain("a.ts:9</a>");
  expect(end).toContain("<span>/other</span>");
});
