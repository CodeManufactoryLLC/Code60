/**
 * Where each campaign's open and closed rows are remembered between launches, apart for each
 * database, as the chats' read markers are: two databases can hold campaigns of the same id.
 */
export const accordionStateKey = (database: string): string =>
  `code60.campaignAccordion:${JSON.stringify([database])}`;

/** The labelled parts of a campaign's accordion, each of which the person can fold. */
/** A section added later is simply open in a state saved before it. */
const ACCORDION_SECTIONS = ["chat", "sides", "assistants", "pulls", "tasks"] as const;
export type AccordionSection = (typeof ACCORDION_SECTIONS)[number];

/** One campaign's remembered state: only what differs from the start is kept. */
interface CampaignEntry {
  readonly closed?: true;
  /** Agent rows the person opened. */
  readonly open?: readonly string[];
  /** Sections the person closed. */
  readonly folded?: readonly AccordionSection[];
}

/**
 * What the person opened or closed, by campaign. Only what differs from the start is kept: a
 * campaign starts open, each of its sections starts open, and an agent row with subagents starts
 * closed.
 */
export type AccordionState = Readonly<Record<string, CampaignEntry>>;

const isKeys = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((key) => typeof key === "string");

const isSection = (value: unknown): value is AccordionSection =>
  ACCORDION_SECTIONS.includes(value as AccordionSection);

/** The entry with nothing in it that matches the start, or none when that leaves it empty. */
function entry(
  closed: boolean,
  open: readonly string[],
  folded: readonly AccordionSection[],
): CampaignEntry | undefined {
  if (!closed && !open.length && !folded.length) return;
  return {
    ...(closed ? { closed: true as const } : {}),
    ...(open.length ? { open } : {}),
    ...(folded.length ? { folded } : {}),
  };
}

/** A stored state, or nothing remembered when what was stored is not usable. */
export function parseAccordionState(stored: string | null | undefined): AccordionState {
  if (!stored) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const state: Record<string, CampaignEntry> = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (!value || typeof value !== "object") continue;
    const { closed, open, folded } = value as {
      closed?: unknown;
      open?: unknown;
      folded?: unknown;
    };
    const keys = isKeys(open) ? [...new Set(open)] : [];
    const sections = Array.isArray(folded) ? [...new Set(folded.filter(isSection))] : [];
    const kept = entry(closed === true, keys, sections);
    if (kept) state[id] = kept;
  }
  return state;
}

/** Whether a campaign's accordion is open; every campaign starts open. */
export const campaignOpen = (state: AccordionState, campaignId: string): boolean =>
  state[campaignId]?.closed !== true;

/** Whether an agent row lists its subagents; each starts closed. */
export const rowOpen = (state: AccordionState, campaignId: string, key: string): boolean =>
  state[campaignId]?.open?.includes(key) === true;

/** Whether one of a campaign's sections lists its rows; each starts open. */
export const sectionOpen = (
  state: AccordionState,
  campaignId: string,
  section: AccordionSection,
): boolean => state[campaignId]?.folded?.includes(section) !== true;

/** The state with one campaign's entry changed, dropped when it holds nothing but the defaults. */
function withEntry(
  state: AccordionState,
  campaignId: string,
  change: { closed?: boolean; open?: readonly string[]; folded?: readonly AccordionSection[] },
): AccordionState {
  const { [campaignId]: now, ...rest } = state;
  const next = entry(
    change.closed ?? now?.closed === true,
    change.open ?? now?.open ?? [],
    change.folded ?? now?.folded ?? [],
  );
  return next ? { ...rest, [campaignId]: next } : rest;
}

/** The state with a campaign opened or closed; the same state when nothing changes. */
export function setCampaignOpen(
  state: AccordionState,
  campaignId: string,
  open: boolean,
): AccordionState {
  if (campaignOpen(state, campaignId) === open) return state;
  return withEntry(state, campaignId, { closed: !open });
}

/** The state with an agent row of a campaign opened or closed. */
export function setRowOpen(
  state: AccordionState,
  campaignId: string,
  key: string,
  open: boolean,
): AccordionState {
  if (rowOpen(state, campaignId, key) === open) return state;
  const keys = (state[campaignId]?.open ?? []).filter((each) => each !== key);
  return withEntry(state, campaignId, { open: open ? [...keys, key] : keys });
}

/** The state with one of a campaign's sections opened or closed. */
export function setSectionOpen(
  state: AccordionState,
  campaignId: string,
  section: AccordionSection,
  open: boolean,
): AccordionState {
  if (sectionOpen(state, campaignId, section) === open) return state;
  const folded = (state[campaignId]?.folded ?? []).filter((each) => each !== section);
  return withEntry(state, campaignId, { folded: open ? folded : [...folded, section] });
}

/** The state without the campaigns the database no longer lists; the same state when none go. */
export function pruneAccordionState(
  state: AccordionState,
  listed: Iterable<string>,
): AccordionState {
  const keep = new Set(listed);
  const ids = Object.keys(state);
  if (ids.every((id) => keep.has(id))) return state;
  return Object.fromEntries(Object.entries(state).filter(([id]) => keep.has(id)));
}

/** What was remembered for a database, or nothing when storage cannot be read. */
export function loadAccordionState(database: string): AccordionState {
  try {
    return parseAccordionState(globalThis.localStorage?.getItem(accordionStateKey(database)));
  } catch {
    return {};
  }
}

export function saveAccordionState(database: string, state: AccordionState): void {
  try {
    globalThis.localStorage?.setItem(accordionStateKey(database), JSON.stringify(state));
  } catch {
    // Kept for this window only when storage is unavailable.
  }
}
