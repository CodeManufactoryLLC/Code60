import { useCallback, useEffect, useRef, useState } from "react";
import type { RunEvent, RunStatus } from "../core/index.js";
import { lastUserTurn, type PendingPrompt } from "./chat-timeline.js";

/** An accepted prompt that is never recorded must not sit in the transcript forever. */
const PENDING_PROMPT_GRACE_MS = 10_000;
const ACTIVE_STATUSES = new Set<RunStatus>(["queued", "running", "waiting"]);

/**
 * The local echo of a prompt between Send and its recorded event. The timeline
 * shows it last and swaps it for the record in place, so sending never flickers.
 */
export function usePendingPrompt(events: readonly RunEvent[], key: string, runStatus?: RunStatus) {
  const [pending, setPending] = useState<(PendingPrompt & { key: string }) | undefined>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sequence = useRef(0);
  const recorded = lastUserTurn(events);
  const clear = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    setPending(undefined);
  }, []);
  useEffect(() => {
    if (pending && (pending.key !== key || recorded > pending.afterTurn)) clear();
  }, [pending, key, recorded, clear]);
  useEffect(() => clear, [clear]);
  const active =
    pending && pending.key === key && recorded <= pending.afterTurn ? pending : undefined;
  // Hold the sending status across the HTTP-reply-to-SSE gap until the run turns active or the prompt lands.
  const sending =
    active !== undefined && (runStatus === undefined || !ACTIVE_STATUSES.has(runStatus));
  return {
    pending: active,
    sending,
    begin(text: string) {
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = undefined;
      setPending({ key, text, afterTurn: recorded });
      return ++sequence.current;
    },
    /** A refused prompt leaves at once; an accepted one waits briefly for its record. */
    settle(accepted: boolean, id = sequence.current) {
      if (id !== sequence.current) return;
      if (!accepted) clear();
      else timer.current = setTimeout(clear, PENDING_PROMPT_GRACE_MS);
    },
  };
}
