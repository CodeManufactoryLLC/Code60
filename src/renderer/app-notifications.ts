import { useEffect, useRef } from "react";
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
