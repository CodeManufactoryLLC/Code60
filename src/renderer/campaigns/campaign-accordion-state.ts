/**
 * Where each campaign's open and closed rows are remembered between launches, apart for each
 * database, as the chats' read markers are: two databases can hold campaigns of the same id.
 */
export const accordionStateKey = (database: string): string =>
  `code60.campaignAccordion:${JSON.stringify([database])}`;

/**
 * What the person opened or closed, by campaign. Only what differs from the start is kept: a
 * campaign starts open, and an agent row with subagents starts closed.
 */
export type AccordionState = Readonly<
  Record<string, { readonly closed?: true; readonly open?: readonly string[] }>
>;

const isKeys = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((key) => typeof key === "string");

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
  const state: Record<string, { closed?: true; open?: string[] }> = {};
  for (const [id, entry] of Object.entries(parsed)) {
    if (!entry || typeof entry !== "object") continue;
    const { closed, open } = entry as { closed?: unknown; open?: unknown };
    const keys = isKeys(open) && open.length ? [...new Set(open)] : undefined;
    if (closed === true || keys)
      state[id] = { ...(closed === true ? { closed } : {}), ...(keys ? { open: keys } : {}) };
  }
  return state;
}

/** Whether a campaign's accordion is open; every campaign starts open. */
export const campaignOpen = (state: AccordionState, campaignId: string): boolean =>
  state[campaignId]?.closed !== true;

/** Whether an agent row lists its subagents; each starts closed. */
export const rowOpen = (state: AccordionState, campaignId: string, key: string): boolean =>
  state[campaignId]?.open?.includes(key) === true;

/** The state with one campaign's entry, dropped when it holds nothing but the defaults. */
function withEntry(
  state: AccordionState,
  campaignId: string,
  closed: boolean,
  open: readonly string[],
): AccordionState {
  const { [campaignId]: _, ...rest } = state;
  if (!closed && !open.length) return rest;
  return {
    ...rest,
    [campaignId]: {
      ...(closed ? { closed: true as const } : {}),
      ...(open.length ? { open } : {}),
    },
  };
}

/** The state with a campaign opened or closed; the same state when nothing changes. */
export function setCampaignOpen(
  state: AccordionState,
  campaignId: string,
  open: boolean,
): AccordionState {
  if (campaignOpen(state, campaignId) === open) return state;
  return withEntry(state, campaignId, !open, state[campaignId]?.open ?? []);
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
  return withEntry(
    state,
    campaignId,
    !campaignOpen(state, campaignId),
    open ? [...keys, key] : keys,
  );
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
