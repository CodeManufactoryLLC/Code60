import { useEffect, useState } from "react";
import { Button as AppButton, ErrorNotice, errorMessage, Icon } from "../../kit.js";
import { type LinePull, pullable, pullBlocked, queuedTimer } from "./factory-line-pull.js";

/**
 * Queued's countdown to the next pull, ticking each second, or Waiting while the Factory builds.
 * `now` is for tests; the page reads the clock.
 */
export function QueuedTimer({ pulls, now }: { pulls: readonly LinePull[]; now?: number }) {
  const [clock, setClock] = useState(() => Date.now());
  const counting = now === undefined && pulls.some(({ next }) => next.kind === "waiting");
  useEffect(() => {
    if (!counting) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  const shown = queuedTimer(pulls, now ?? clock);
  if (!shown) return null;
  return (
    // A timer role is not read out on every second; the label is there when someone looks.
    <span
      className="factory-line-timer"
      role="timer"
      aria-live="off"
      aria-label={shown.label}
      title={shown.label}
    >
      {shown.text}
    </span>
  );
}

/**
 * Building's Pull now: each project's Factory pulls its first queued spec without waiting out the
 * minutes between builds. Off while nothing queued can start.
 */
export function PullNow({
  pulls,
  onPull,
}: {
  pulls: readonly LinePull[];
  /** Asks one project's Factory to pull now. */
  onPull(projectId: string): Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = pullable(pulls);
  const blocked = pullBlocked(pulls);
  const pull = async () => {
    setBusy(true);
    setError("");
    const failed: string[] = [];
    for (const { projectId } of ready)
      await onPull(projectId).catch((cause: unknown) =>
        failed.push(errorMessage(cause, "Try again.")),
      );
    setBusy(false);
    if (failed.length > 0) setError(`Could not pull from the queue. ${failed.join(" ")}`);
  };
  return (
    <>
      <AppButton
        variant="quiet"
        className="small factory-line-add"
        aria-label="Pull now"
        // Disabled, the hover text says why.
        title={blocked ?? "Pull now"}
        disabled={!!blocked || busy}
        onClick={() => void pull()}
      >
        <Icon name="download" />
      </AppButton>
      {error && <ErrorNotice message={error} />}
    </>
  );
}
