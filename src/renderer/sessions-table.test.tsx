import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import type { SessionRow } from "./session-presentation.js";
import { SessionsTable } from "./sessions.js";
import { defaultTextStyles } from "./typography.js";

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const row = (id: string, status: SessionRow["status"], started: number): SessionRow => ({
  id,
  project: "shop",
  shortId: id,
  agent: "claude",
  status,
  statusLabel: status,
  turns: 1,
  approvals: 0,
  branch: null,
  pid: null,
  startedAt: ago(started),
});

it("shows what each run needs from the person and lists those runs first", () => {
  const events: Record<string, RunEvent[]> = {
    quiet: [{ runId: "quiet", at: ago(15), type: "message", text: "…" }],
    asking: [{ runId: "asking", at: ago(6), type: "status", status: "waiting" }],
    busy: [{ runId: "busy", at: ago(0), type: "message", text: "…" }],
  };
  const html = renderToStaticMarkup(
    <SessionsTable
      tableId="sessions"
      rows={[row("busy", "running", 1), row("quiet", "running", 30), row("asking", "waiting", 40)]}
      events={events}
      charts={false}
      chartTickMs={5000}
      visible={false}
      onAdd={() => {}}
      addDisabled={false}
      onActions={() => {}}
      selected={undefined}
      onSelect={() => {}}
      lines={{ horizontal: true, vertical: false, heading: false }}
      density="high"
      fit
      textStyles={defaultTextStyles}
    />,
  );
  expect(html).toContain("Attention");
  const asking = html.indexOf("Needs you, 6 min");
  const quiet = html.indexOf("Quiet for 15 min");
  const busy = html.indexOf("Select shop", quiet);
  expect(asking).toBeGreaterThan(0);
  expect(quiet).toBeGreaterThan(asking);
  expect(busy).toBeGreaterThan(quiet);
  expect(html).toMatch(/data-emphasis="decision"[^>]*>.*?Needs you, 6 min/);
  expect(html).toMatch(/data-emphasis="abnormal"[^>]*>.*?Quiet for 15 min/);
});
