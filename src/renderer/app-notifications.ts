import { useCallback, useEffect, useMemo, useRef } from "react";
import { isConnectionLoss } from "./browser-client.js";
import { maxToasts, type ToastMessage, type ToastTone } from "./overlays.js";

/**
 * The toasts after a new one arrives: the newest few, without a second copy of a plain toast
 * that is still showing, because the same failure reported again is not a new event.
 */
export function withNotification(current: ToastMessage[], next: ToastMessage): ToastMessage[] {
  const repeated = current.some(
    (item) => item.tone === next.tone && item.text === next.text && !item.action && !next.action,
  );
  return repeated ? current : [...current.slice(-(maxToasts - 1)), next];
}

/** How long a background failure must stay away before the same message is reported again. */
export const REPEAT_QUIET_MS = 10 * 60_000;

/**
 * Background failures, such as a live view that could not be read, recur on every retry, view
 * change or reconnect. The same message again is not a new event, so it is reported once while it
 * keeps recurring, and again only after it has stayed away for `quietMs`.
 */
export class RepeatedFailures {
  private readonly seen = new Map<string, number>();
  constructor(private readonly quietMs = REPEAT_QUIET_MS) {}
  /** Whether this failure is news worth reporting now. */
  report(message: string, now = Date.now()): boolean {
    const last = this.seen.get(message);
    for (const [text, at] of this.seen) if (now - at > this.quietMs) this.seen.delete(text);
    this.seen.set(message, now);
    return last === undefined || now - last > this.quietMs;
  }
}

/**
 * Passes a background failure on to `fail` only when it is news (`RepeatedFailures`). The
 * returned callback keeps its identity while `fail` does, so streams keyed on it are not restarted.
 */
export function useBackgroundFailure(fail: (message: string) => void): (message: string) => void {
  const failures = useMemo(() => new RepeatedFailures(), []);
  return useCallback(
    (message: string) => {
      if (failures.report(message)) fail(message);
    },
    [failures, fail],
  );
}

/**
 * Reports an app-wide failure where the user is: an error toast, unless `shownInPlace` says the
 * current screen displays the error itself. A lost connection is left to the header's status and
 * reconnect flow. The error is cleared once it is toasted.
 */
export function useErrorToast(
  error: string,
  setError: (value: string) => void,
  shownInPlace: boolean,
  notify: (text: string, tone: ToastTone) => void,
) {
  const inPlace = useRef(shownInPlace);
  inPlace.current = shownInPlace;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => {
    if (!error || inPlace.current) return;
    if (!isConnectionLoss(error)) notifyRef.current(error, "error");
    setError("");
  }, [error, setError]);
}
