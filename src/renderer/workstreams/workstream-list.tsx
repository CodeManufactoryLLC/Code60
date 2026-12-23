import { Add } from "@carbon/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkstreamFileEntry } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { ErrorNotice } from "../error-notice.js";
import { type CardTab, WorkstreamCard } from "./workstream-card.js";
import { Group } from "./workstream-group.js";
import {
  isQuiet,
  matchingViews,
  type WorkstreamItem,
  type WorkstreamRow,
  type WorkstreamView,
} from "./workstream-model.js";

/** What choosing something in a workstream's card does. */
export interface WorkstreamHandlers {
  files(workstreamId: string, path: string): Promise<WorkstreamFileEntry[]>;
  /** Shows the workstream's Home. */
  onOpen(workstreamId: string): void;
  /** Opens the Work Owner's chat, started first when the workstream has none yet. */
  onOwner(workstreamId: string): void;
  onAgent(runId: string): void;
  onAssistant(assistantId: string): void;
  onNewAssistant(workstreamId: string): void;
  onEditAssistant(assistantId: string): void;
  onArchiveAssistant(assistantId: string): void;
  onRestoreAssistant(assistantId: string): void;
  onItem(item: WorkstreamItem): void;
}

export interface WorkstreamListProps extends WorkstreamHandlers {
  views: readonly WorkstreamView[] | undefined;
  error: string;
  /** Read listed folders again when this goes up. */
  version: number;
  query: string;
  selected: WorkstreamRow | undefined;
  disabled: boolean;
  onCreate(): void;
  onReopen(workstreamId: string): void;
}

const toggled = (now: ReadonlySet<string>, id: string, on: boolean) => {
  const next = new Set(now);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

/** Every workstream as a card, above the other chats. */
export function WorkstreamList({
  views,
  error,
  version,
  query,
  selected,
  disabled,
  onCreate,
  onReopen,
  ...handlers
}: WorkstreamListProps) {
  // Kept here, so a card that moves in or out of Quiet stays as the person left it.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [tabs, setTabs] = useState<ReadonlyMap<string, CardTab>>(() => new Map());
  const [subagents, setSubagents] = useState<ReadonlySet<string>>(() => new Set());
  const shown = useMemo(() => matchingViews(views ?? [], query), [views, query]);
  const shownId = selected && "workstreamId" in selected ? selected.workstreamId : undefined;
  const current = views?.find(({ summary }) => summary.id === shownId);
  const currentQuiet = !!current && isQuiet(current);
  // One that falls quiet while it is open keeps its place until the person leaves it.
  const [kept, setKept] = useState<string>();
  const keep = shownId && (!currentQuiet || kept === shownId) ? shownId : undefined;
  if (current && kept !== keep) setKept(keep);
  const unfold = useCallback((id: string) => setOpened((now) => toggled(now, id, true)), []);
  useEffect(() => {
    if (shownId) unfold(shownId);
  }, [shownId, unfold]);

  const searching = query.trim() !== "";
  if (searching && !shown.length) return null;
  const quiet = (view: WorkstreamView) => !searching && view.summary.id !== keep && isQuiet(view);
  const live = shown.filter(({ summary }) => !summary.archived);
  const resting = live.filter(quiet);
  const archived = shown.filter(({ summary }) => summary.archived);
  const card = (view: WorkstreamView) => {
    const { id } = view.summary;
    return (
      <WorkstreamCard
        key={id}
        {...handlers}
        view={view}
        version={version}
        selected={shownId === id ? selected : undefined}
        disabled={disabled}
        open={opened.has(id)}
        onToggle={(open) => setOpened((now) => toggled(now, id, open))}
        onOpen={() => {
          unfold(id);
          handlers.onOpen(id);
        }}
        tab={tabs.get(id) ?? "chats"}
        onTab={(tab) => setTabs((now) => new Map(now).set(id, tab))}
        subagents={subagents.has(id)}
        onSubagents={(on) => setSubagents((now) => toggled(now, id, on))}
      />
    );
  };
  return (
    <section className="workstream-list" aria-label="Workstreams">
      <Button
        type="button"
        variant="quiet"
        className="small"
        disabled={disabled}
        onClick={onCreate}
      >
        <Add />
        Create Workstream
      </Button>
      {error && <ErrorNotice message={error} />}
      {live.filter((view) => !quiet(view)).map(card)}
      {resting.length > 0 && (
        <Group
          label="Quiet"
          count={resting.length}
          reveal={resting.some(({ summary }) => summary.id === shownId)}
        >
          {resting.map(card)}
        </Group>
      )}
      {archived.length > 0 && (
        <Group label="Archived" count={archived.length}>
          <ul className="workstream-rows">
            {archived.map(({ summary }) => (
              <li key={summary.id}>
                <button
                  type="button"
                  className="workstream-row"
                  title="Reopen"
                  disabled={disabled}
                  onClick={() => onReopen(summary.id)}
                >
                  <span className="workstream-row-name">{summary.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </Group>
      )}
    </section>
  );
}
