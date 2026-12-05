import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AlertRecord,
  AlertRequest,
  AlertSnapshot,
  ApplicationClient,
} from "../bridge/index.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";

export interface AlertsState {
  items: readonly AlertRecord[];
  /** True once the first alert list has arrived. */
  loaded: boolean;
  unreadCount: number;
  error: string;
  markRead(id: string): Promise<void>;
  markUnread(id: string): Promise<void>;
  markAllRead(): Promise<void>;
  dismiss(id: string): Promise<void>;
  clearRead(): Promise<void>;
}

/** Format an alert timestamp concisely relative to the current clock. */
export function formatAlertTime(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const deltaSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (deltaSeconds < 60) return "Just now";
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatDateTime(parsed, { empty: "", invalid: "" });
}

export function acceptAlertSnapshot(
  current: AlertSnapshot | null,
  incoming: AlertSnapshot,
): AlertSnapshot {
  if (!current || incoming.revision >= current.revision) return incoming;
  return current;
}

export function useAlerts(api: ApplicationClient, enabled: boolean): AlertsState {
  const [snapshot, setSnapshot] = useState<AlertSnapshot | null>(null);
  const [error, setError] = useState("");
  const latestRevision = useRef(-1);
  const mounted = useRef(true);

  const accept = useCallback((incoming: AlertSnapshot) => {
    if (!mounted.current) return;
    if (incoming.revision < latestRevision.current) return;
    latestRevision.current = incoming.revision;
    setSnapshot((current) => acceptAlertSnapshot(current, incoming));
    setError("");
  }, []);

  useEffect(() => {
    mounted.current = true;
    latestRevision.current = -1;
    if (!enabled || !api.alerts) {
      setSnapshot(null);
      setError("");
      return () => {
        mounted.current = false;
      };
    }
    let active = true;
    // Subscribe before the initial read so updates arriving during load are never missed.
    const unsubscribe =
      api.onAlertsChanged?.((incoming) => {
        if (active) accept(incoming);
      }) ?? (() => {});
    void api
      .alerts({ action: "list" })
      .then((initial) => {
        if (active) accept(initial);
      })
      .catch((cause: unknown) => {
        if (active && mounted.current) {
          setError(errorMessage(cause, "Could not load alerts."));
        }
      });
    return () => {
      active = false;
      mounted.current = false;
      unsubscribe();
    };
  }, [api, enabled, accept]);

  const send = useCallback(
    async (request: AlertRequest) => {
      if (!api.alerts) return;
      try {
        const next = await api.alerts(request);
        accept(next);
      } catch (cause: unknown) {
        if (mounted.current) {
          setError(errorMessage(cause, "Could not update alerts."));
        }
      }
    },
    [api, accept],
  );

  const markRead = useCallback((id: string) => send({ action: "mark-read", id }), [send]);
  const markUnread = useCallback((id: string) => send({ action: "mark-unread", id }), [send]);
  const markAllRead = useCallback(() => send({ action: "mark-all-read" }), [send]);
  const dismiss = useCallback((id: string) => send({ action: "dismiss", id }), [send]);
  const clearRead = useCallback(() => send({ action: "clear-read" }), [send]);

  return {
    items: snapshot?.alerts ?? [],
    loaded: snapshot !== null,
    unreadCount: snapshot?.unreadCount ?? 0,
    error,
    markRead,
    markUnread,
    markAllRead,
    dismiss,
    clearRead,
  };
}

/** The alert a `#alert=<id>` link names; the desktop shell opens one when a notification is clicked. */
export function alertIdFromHash(hash: string): string | null {
  const match = /^#alert=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
    hash,
  );
  return match?.[1]?.toLowerCase() ?? null;
}

/**
 * What to do with an alert link once alerts are known: open the alert, drop a link to one that is
 * gone, or keep waiting for the first alert list.
 */
export function resolveAlertLink(
  id: string | null,
  alerts: Pick<AlertsState, "items" | "loaded">,
): { kind: "wait" } | { kind: "drop" } | { kind: "open"; alert: AlertRecord } {
  if (!id || !alerts.loaded) return { kind: id ? "wait" : "drop" };
  const alert = alerts.items.find((item) => item.id === id);
  return alert ? { kind: "open", alert } : { kind: "drop" };
}

/** The alert a link in the address names, removing the link so a reload does not reopen it. */
export function takeAlertLink(
  address: Pick<Location, "hash" | "pathname" | "search">,
  history: Pick<History, "replaceState">,
): string | null {
  const id = alertIdFromHash(address.hash);
  if (id) history.replaceState(null, "", `${address.pathname}${address.search}`);
  return id;
}

/** Opens a pending alert link once alerts are known; true when the link is done with. */
export function settleAlertLink(
  id: string | null,
  alerts: Pick<AlertsState, "items" | "loaded">,
  open: (alert: AlertRecord) => void,
): boolean {
  const next = resolveAlertLink(id, alerts);
  if (next.kind === "open") open(next.alert);
  return next.kind !== "wait";
}

/** Opens the alert a `#alert=<id>` link names, then removes the link from the address. */
export function useAlertLink(
  alerts: Pick<AlertsState, "items" | "loaded">,
  open: (alert: AlertRecord) => void,
): void {
  const [pending, setPending] = useState<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const read = () => {
      const id = takeAlertLink(location, history);
      if (id) setPending(id);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  useEffect(() => {
    if (pending && settleAlertLink(pending, alerts, openRef.current)) setPending(null);
  }, [pending, alerts]);
}
