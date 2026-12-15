import { useMemo } from "react";
import type { RunEvent } from "../core/index.js";
import { DataTable, type TableOptions } from "./data-table.js";
import { formatDateTime } from "./date-format.js";
import { PageTitle } from "./page-title.js";
import { ProjectFilter } from "./plugins/index.js";
import { type HistoryPageProps, type HistoryRun, TranscriptNotice } from "./transcripts.js";

export interface MessageRow {
  id: string;
  at: string;
  /** The folder name of the run's project; empty for a run of no known project. */
  project: string;
  agent: string;
  session: string;
  kind: "Prompt" | "Message" | "Thought";
  text: string;
}

const columns = [
  { key: "at", title: "Time", width: 160, filter: "date" },
  { key: "project", title: "Project", width: 140 },
  { key: "agent", title: "Agent", width: 150 },
  { key: "session", title: "Session", width: 100 },
  { key: "kind", title: "Type", width: 110, filter: "category" },
  { key: "text", title: "Message", width: 540 },
] satisfies {
  key: keyof MessageRow & string;
  title: string;
  width: number;
  filter?: "date" | "category";
}[];

export function messageRows(
  runs: readonly HistoryRun[],
  events: Readonly<Record<string, readonly RunEvent[]>>,
): MessageRow[] {
  const rows: MessageRow[] = [];
  for (const run of runs) {
    const runId = run.record.id;
    let open: MessageRow | undefined;
    for (const [index, event] of (events[runId] ?? []).entries()) {
      if (event.type === "message" || event.type === "thought") {
        const kind = event.type === "message" ? "Message" : "Thought";
        if (open?.kind === kind) {
          open.text += event.text;
        } else {
          open = {
            id: `${runId}:${index}`,
            at: event.at,
            project: run.project ?? "",
            agent: run.record.agent,
            session: runId.slice(-6),
            kind,
            text: event.text,
          };
          rows.push(open);
        }
        continue;
      }
      open = undefined;
      if (event.type === "prompt") {
        rows.push({
          id: `${runId}:${index}`,
          at: event.at,
          project: run.project ?? "",
          agent: run.record.agent,
          session: runId.slice(-6),
          kind: "Prompt",
          text: event.text,
        });
      }
    }
  }
  return rows;
}

const display = (row: MessageRow, key: keyof MessageRow & string): string => {
  if (key !== "at") return row[key];
  return formatDateTime(row.at, { empty: "Unknown", invalid: "Unknown" });
};

export function MessagesPage({
  runs,
  data,
  projects,
  filter,
  workspace,
  lines,
  density,
  fit,
  textStyles,
  onFilter,
}: Pick<TableOptions, "lines" | "density" | "fit" | "textStyles"> & HistoryPageProps) {
  const rows = useMemo(() => messageRows(runs, data.events), [runs, data.events]);
  const known = projects.length > 0;
  const choose = <ProjectFilter projects={projects} value={filter} onChoose={onFilter} />;
  return (
    <main className="sessions" aria-label="Messages" data-heading-lines={lines.heading}>
      {!known && (
        <header className="table-controls">
          <PageTitle page="messages" className="table-title" />
        </header>
      )}
      <TranscriptNotice data={data} />
      {known && (
        <DataTable
          tableId="messages"
          workspace={workspace}
          pageActionBar={choose}
          rows={rows}
          columns={columns}
          display={display}
          initialSort="at"
          initialDescending
          selected={undefined}
          onSelect={() => {}}
          lines={lines}
          density={density}
          fit={fit}
          textStyles={textStyles}
        />
      )}
      {!rows.length && !data.pending && (
        <p className="configuration-empty muted">
          {known ? "No chat messages available." : "Open a project to view its chat messages."}
        </p>
      )}
    </main>
  );
}
