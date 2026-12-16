// What the shell shows for alerts that need the user (SEC-1.6.11): system notifications, a badge
// and tray status. The backend prepares the summary at the detail level the user chose; the shell
// keeps it in memory only and never logs or stores it.

/** One notification, as the backend's `attention` management action reports it. */
interface AttentionNotice {
  id: string;
  title: string;
  body?: string;
}

/** The backend's `attention` summary, as far as the shell reads it. */
export interface Attention {
  needsYou: number;
  notices: AttentionNotice[];
}

/** What to show after one read of the summary. */
export interface AttentionView {
  /** Notice ids seen so far, to pass to the next call. */
  seen: Set<string>;
  notification: AttentionNotice | null;
  badge: number;
  tooltip: string;
}

const ALERT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 256;
const MAX_NOTICES = 50;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_TEXT) : undefined;

/** The summary in a management response, or null when it is missing or malformed. */
export function readAttention(value: unknown): Attention | null {
  if (typeof value !== "object" || value === null) return null;
  const { needsYou, notices } = value as { needsYou?: unknown; notices?: unknown };
  if (typeof needsYou !== "number" || !Number.isSafeInteger(needsYou) || needsYou < 0) return null;
  if (!Array.isArray(notices)) return null;
  const read: AttentionNotice[] = [];
  for (const notice of notices.slice(0, MAX_NOTICES)) {
    if (typeof notice !== "object" || notice === null) return null;
    const { id, title, body } = notice as { id?: unknown; title?: unknown; body?: unknown };
    const heading = text(title);
    if (typeof id !== "string" || !ALERT_ID.test(id) || !heading) return null;
    const detail = text(body);
    read.push({ id: id.toLowerCase(), title: heading, ...(detail ? { body: detail } : {}) });
  }
  return { needsYou, notices: read };
}

/**
 * The next notification, badge and tooltip. The first summary only records what exists, so
 * starting Code60 never replays old alerts; afterwards each new notice is shown once, and never
 * while the window is in front, where the header's alerts already show it.
 */
export function nextAttention(
  seen: ReadonlySet<string> | null,
  attention: Attention,
  windowInFront: boolean,
): AttentionView {
  const fresh = seen ? attention.notices.filter((notice) => !seen.has(notice.id)) : [];
  const [newest] = fresh;
  let notification: AttentionNotice | null = null;
  if (newest && !windowInFront)
    notification =
      fresh.length === 1 ? newest : { id: newest.id, title: `${fresh.length} new alerts` };
  const { needsYou } = attention;
  return {
    seen: new Set(attention.notices.map((notice) => notice.id)),
    notification,
    badge: needsYou,
    tooltip: needsYou
      ? `Code60: ${needsYou} ${needsYou === 1 ? "item needs" : "items need"} you`
      : "Code60",
  };
}

/** The address that opens one alert in the interface, from the window's current address. */
export function alertAddress(current: string, origin: string, id: string): string {
  const url = new URL(current.startsWith(origin) ? current : origin);
  url.hash = `alert=${id}`;
  return url.toString();
}

/** How often the shell reads what needs the user, over the loopback management connection. */
const ATTENTION_POLL_MS = 3000;

/**
 * Reads the attention summary on a fixed beat, one read at a time, so a slow answer never shows
 * the same notification twice. A failed read (a backend without the action, or one restarting)
 * is skipped. Only attention is timed here: the opt-in update check keeps its own daily schedule in updater.ts (SEC-4.4.4).
 */
export function pollAttention(
  read: () => Promise<void>,
  every = ATTENTION_POLL_MS,
  timers: Pick<typeof globalThis, "setInterval" | "clearInterval"> = globalThis,
): () => void {
  let reading = false;
  const timer = timers.setInterval(() => {
    if (reading) return;
    reading = true;
    read()
      .catch(() => {})
      .finally(() => {
        reading = false;
      });
  }, every);
  return () => timers.clearInterval(timer);
}
