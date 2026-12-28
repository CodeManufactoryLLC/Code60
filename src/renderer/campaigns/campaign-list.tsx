import { Add } from "@carbon/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "../carbon/button.js";
import { conversationId } from "../chats.js";
import { ErrorNotice } from "../error-notice.js";
import type { UnreadCounts } from "./campaign-accordion.js";
import {
  type AccordionState,
  campaignOpen,
  loadAccordionState,
  pruneAccordionState,
  rowOpen,
  saveAccordionState,
  sectionOpen,
  setCampaignOpen,
  setRowOpen,
  setSectionOpen,
} from "./campaign-accordion-state.js";
import { CampaignCard } from "./campaign-card.js";
import {
  type CampaignItem,
  type CampaignRow,
  type CampaignView,
  matchingViews,
} from "./campaign-model.js";

/** What choosing something in a campaign's accordion does. */
export interface CampaignHandlers {
  /**
   * Opens the Work Owner's chat (the campaign's header), started first when the campaign has none
   * yet. It never opens or closes the accordion.
   */
  onOwner(campaignId: string): void;
  onAgent(runId: string): void;
  onAssistant(assistantId: string): void;
  onNewAssistant(campaignId: string): void;
  /** Makes a side chat in the campaign at once, with no form, and shows its chat. */
  onNewSideChat(campaignId: string): void;
  onItem(item: CampaignItem): void;
}

export interface CampaignListProps extends CampaignHandlers {
  views: readonly CampaignView[] | undefined;
  error: string;
  query: string;
  /** Unread replies by conversation, for the mark after a row's name. */
  unread?: UnreadCounts | undefined;
  /** The connected database, whose campaigns' open rows are remembered apart. */
  database?: string | undefined;
  selected: CampaignRow | undefined;
  disabled: boolean;
  /** Shown when a non-empty search query matches no campaigns; defaults to nothing. */
  emptySearch?: import("react").ReactNode;
  onCreate(): void;
}

const loaded = (database: string | undefined) => ({
  database,
  state: database === undefined ? {} : loadAccordionState(database),
});

/** What the person opened and closed in this database (campaigns, rows, sections), remembered across launches. */
function useAccordionState(database: string | undefined) {
  const [held, setHeld] = useState<{ database: string | undefined; state: AccordionState }>(() =>
    loaded(database),
  );
  // Another database brings its own state at once, not after a render of the old one.
  let current = held;
  if (held.database !== database) {
    current = loaded(database);
    setHeld(current);
  }
  const change = useCallback((next: (now: AccordionState) => AccordionState) => {
    setHeld((now) => {
      const after = next(now.state);
      if (after === now.state) return now;
      if (now.database !== undefined) saveAccordionState(now.database, after);
      return { ...now, state: after };
    });
  }, []);
  return [current.state, change] as const;
}

/** Every campaign as an accordion, above the other chats. */
export function CampaignList({
  views,
  error,
  query,
  unread,
  database,
  selected,
  disabled,
  emptySearch,
  onCreate,
  ...handlers
}: CampaignListProps) {
  const [accordion, change] = useAccordionState(database);
  // Once the list is read, what is kept for campaigns it no longer holds is dropped.
  const listed = views?.map(({ summary }) => summary.id).join("\n");
  useEffect(() => {
    if (listed === undefined) return;
    const ids = listed ? listed.split("\n") : [];
    change((now) => pruneAccordionState(now, ids));
  }, [listed, change]);
  const shown = useMemo(() => matchingViews(views ?? [], query), [views, query]);
  const shownId = selected && "campaignId" in selected ? selected.campaignId : undefined;
  // What is shown from inside a campaign opens it, except the Work Owner's chat: its header
  // stands for it and stays as the person left it.
  const shownOwner = shownId && views?.find(({ summary }) => summary.id === shownId)?.owner;
  const managerShown =
    selected?.kind === "agent" && !!shownOwner && conversationId(shownOwner) === selected.runId;
  const unfolding = managerShown ? undefined : shownId;
  useEffect(() => {
    if (unfolding) change((now) => setCampaignOpen(now, unfolding, true));
  }, [unfolding, change]);

  const searching = query.trim() !== "";
  if (searching && !shown.length) return emptySearch ?? null;
  // Archived campaigns are listed only in Settings, Archive (REQ-016).
  // Every non-archived campaign stays in its fixed position until manually archived or deleted.
  const live = shown.filter(({ summary }) => !summary.archived);
  const card = (view: CampaignView) => {
    const { id } = view.summary;
    return (
      <CampaignCard
        key={id}
        {...handlers}
        view={view}
        selected={shownId === id ? selected : undefined}
        disabled={disabled}
        unread={unread}
        open={campaignOpen(accordion, id)}
        onToggle={(open) => change((now) => setCampaignOpen(now, id, open))}
        rowOpen={(key) => rowOpen(accordion, id, key)}
        onRow={(key, open) => change((now) => setRowOpen(now, id, key, open))}
        sectionOpen={(section) => sectionOpen(accordion, id, section)}
        onSection={(section, open) => change((now) => setSectionOpen(now, id, section, open))}
      />
    );
  };
  return (
    <section className="campaign-list" aria-label="Campaigns">
      <Button
        type="button"
        variant="quiet"
        className="small"
        disabled={disabled}
        onClick={onCreate}
      >
        <Add />
        Create Campaign
      </Button>
      {error && <ErrorNotice message={error} />}
      {live.map(card)}
    </section>
  );
}
