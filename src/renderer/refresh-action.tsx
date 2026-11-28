import { Renew } from "@carbon/icons-react";
import { Button, IconButton } from "@carbon/react";
import { useTicker } from "./ticker.js";

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isYesterday(date: Date, now: Date): boolean {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return sameCalendarDay(date, yesterday);
}

/**
 * Concise relative or local timestamp for "Last checked: <time>" indicators (UX-3.2.5):
 * "Just now", "10s ago", "12m ago", "8:00 PM", "Yesterday", or "Nov 5".
 */
export function formatLastChecked(
  at: string | number | null | undefined,
  now = Date.now(),
): string {
  if (at === null || at === undefined || at === "") return "Never";
  const ms = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(ms)) return "Never";
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 5) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const date = new Date(ms);
  const current = new Date(now);
  if (sameCalendarDay(date, current)) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  if (isYesterday(date, current)) return "Yesterday";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function RefreshAction({
  lastCheckedAt,
  onRefresh,
  disabled = false,
  busy = false,
  label = "Refresh",
  ariaLabel,
  showLabel = false,
  className,
}: {
  lastCheckedAt?: string | number | null | undefined;
  onRefresh(): void;
  disabled?: boolean | undefined;
  busy?: boolean | undefined;
  label?: string | undefined;
  ariaLabel?: string | undefined;
  showLabel?: boolean | undefined;
  className?: string | undefined;
}) {
  const now = useTicker(Boolean(lastCheckedAt), 10_000);
  const formatted = formatLastChecked(lastCheckedAt, now);
  return (
    <span className={className ? `refresh-action ${className}` : "refresh-action"}>
      <span className="refresh-last-checked" data-testid="last-checked">
        Last checked: {formatted}
      </span>
      {showLabel ? (
        <Button
          type="button"
          kind="ghost"
          size="md"
          renderIcon={Renew}
          disabled={disabled || busy}
          aria-label={ariaLabel}
          onClick={onRefresh}
        >
          {busy ? "Refreshing…" : label}
        </Button>
      ) : (
        <IconButton
          type="button"
          kind="ghost"
          size="md"
          align="bottom-right"
          enterDelayMs={400}
          label={busy ? "Refreshing…" : label}
          aria-label={ariaLabel ?? label}
          disabled={disabled || busy}
          onClick={onRefresh}
        >
          <Renew />
        </IconButton>
      )}
    </span>
  );
}
