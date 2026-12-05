import {
  CheckmarkFilled,
  CheckmarkOutline,
  InProgress,
  Time,
  WarningAltFilled,
} from "@carbon/icons-react";
import {
  ActionableNotification,
  ContentSwitcher,
  Link,
  OverflowMenu,
  OverflowMenuItem,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableExpandedRow,
  TableExpandHeader,
  TableExpandRow,
  TableHead,
  TableHeader,
  TableRow,
  Toggle,
} from "@carbon/react";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type ApplicationClient,
  DEBUG_AUTONOMY,
  DEBUG_PERSON_REASON_LABELS,
  DEBUG_REPAIRS,
  DEBUG_RUNBOOKS,
  type DebugAutonomyDomain,
  type DebugCase,
  type DebugDeepLink,
  type DebugLoop,
  type DebugMetrics,
  type DebugRepairAttempt,
  type DebugSnapshot,
  debugRepairAvailability,
} from "../bridge/index.js";
import { formatDateTime } from "./date-format.js";
import {
  DEBUG_CASE_FILTERS,
  DEBUG_HOLDER_LABELS,
  type DebugCaseAction,
  type DebugCaseFilter,
  type DebugHandledStatus,
  type DebugProblemRow,
  debugCaseActions,
  debugCaseTimeline,
  debugFilterCounts,
  debugLoopActions,
  debugProblemRows,
  debugRowTime,
  describeDebugAttemptResult,
  filterDebugRows,
  formatDebugMinutes,
} from "./debugger-cases.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import type { ToastTone } from "./overlays.js";
import { PageTitle } from "./page-title.js";
import { RefreshAction } from "./refresh-action.js";
import { useDocumentVisible } from "./use-document-visible.js";

export {
  debugEscalateAvailability,
  describeDebugSymptom,
  formatDebugMinutes,
} from "./debugger-cases.js";

export interface DebugMetricTile {
  id: string;
  label: string;
  value: string;
}

/** The phase 1 measures shown above the case list, in reading order. */
export function debugMetricTiles(metrics: DebugMetrics): DebugMetricTile[] {
  const window = `last ${metrics.windowDays} days`;
  return [
    { id: "open", label: "Open problems", value: String(metrics.open) },
    { id: "waiting", label: "Waiting on you", value: String(metrics.owners.person) },
    {
      id: "automatic",
      label: `Fixed automatically, ${window}`,
      value: String(metrics.fixedAutomatically),
    },
    { id: "relay", label: `Fixed by Relay, ${window}`, value: String(metrics.fixedByRelay) },
    {
      id: "cleared",
      label: `Cleared on recheck, ${window}`,
      value: String(metrics.clearedOnRecheck),
    },
    { id: "person", label: `Closed by a person, ${window}`, value: String(metrics.closedByPerson) },
    {
      id: "rate",
      label: "Fixed without you",
      value:
        metrics.autonomousRate === null
          ? "None yet"
          : `${Math.round(metrics.autonomousRate * 100)}%`,
    },
    {
      id: "median",
      label: "Median time to resolve",
      value: formatDebugMinutes(metrics.medianMinutesToResolve),
    },
  ];
}

/** One repair attempt in plain words: when, who started it, and what came of it. */
export function describeDebugAttempt(attempt: DebugRepairAttempt): string {
  return `${formatDateTime(attempt.startedAt)}, ${describeDebugAttemptResult(attempt)}`;
}

const HANDLED_ICONS: Readonly<Record<DebugHandledStatus, typeof CheckmarkFilled>> = {
  fixed: CheckmarkFilled,
  closed: CheckmarkOutline,
  working: InProgress,
  pending: Time,
  waiting: WarningAltFilled,
};

export interface DebuggerViewProps {
  snapshot: DebugSnapshot | null;
  loading: boolean;
  busy: boolean;
  failure: { message: string; retry?: () => void } | null;
  lastCheckedAt: number | null;
  focusCaseId?: string | undefined;
  onRefresh(): void;
  onDiagnose(): void;
  onRecheck(caseId: string): void;
  onClose(caseId: string): void;
  onRepair(caseId: string): void;
  onAutonomy(domain: DebugAutonomyDomain, enabled: boolean): void;
  onEscalate(caseId: string): void;
  onEscalation(enabled: boolean): void;
  onNavigate?(link: DebugDeepLink): void;
}

const COLUMNS = 7;

/** Stateless page body, so it renders the same in the browser and in tests. */
export function DebuggerView({
  snapshot,
  loading,
  busy,
  failure,
  lastCheckedAt,
  focusCaseId,
  onRefresh,
  onDiagnose,
  onRecheck,
  onClose,
  onRepair,
  onAutonomy,
  onEscalate,
  onEscalation,
  onNavigate,
}: DebuggerViewProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState<DebugCaseFilter>("all");
  const casesHeadingId = useId();
  const autonomyHeadingId = useId();
  const autonomy = snapshot?.autonomy ?? null;
  const now = new Date();
  const diagnosing = snapshot?.diagnosing ?? false;
  const rows = snapshot ? debugProblemRows(snapshot, now) : [];
  const counts = debugFilterCounts(rows);
  const shown = filterDebugRows(rows, filter);
  const isExpanded = (id: string) => expanded.has(id) || id === focusCaseId;
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const perform = (action: DebugCaseAction, row: DebugProblemRow) => {
    if (action.link) onNavigate?.(action.link);
    else if (row.kind !== "case") return;
    else if (action.id === "repair") onRepair(row.item.id);
    else if (action.id === "recheck") onRecheck(row.item.id);
    else if (action.id === "escalate") onEscalate(row.item.id);
    else if (action.id === "close") onClose(row.item.id);
  };

  return (
    <section className="debugger-page" aria-label="Debugger">
      <header className="table-controls">
        <PageTitle
          page="debugger"
          className="table-title"
          actionBarItems={
            <RefreshAction
              lastCheckedAt={lastCheckedAt}
              busy={loading}
              disabled={busy}
              onRefresh={onRefresh}
            />
          }
          primaryAction={{
            id: "debugger-diagnose",
            label: diagnosing ? "Diagnosing…" : "Diagnose everything",
            run: onDiagnose,
            disabled: diagnosing || busy || loading,
          }}
        />
      </header>

      {failure && (
        <ErrorNotice
          message={failure.message}
          action={failure.retry ? { label: "Retry", onClick: failure.retry } : undefined}
          className="debugger-notification"
        />
      )}

      {snapshot?.storageWarning && (
        <ActionableNotification
          kind="warning"
          title="Could not save Debugger cases."
          subtitle={snapshot.storageWarning}
          lowContrast
          hideCloseButton
          className="debugger-notification"
        />
      )}

      {snapshot && (
        <dl className="debugger-metrics" aria-label="Debugger measures">
          {debugMetricTiles(snapshot.metrics).map((tile) => (
            <div key={tile.id} className="debugger-metric">
              <dt>{tile.label}</dt>
              <dd>{tile.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <section className="debugger-section" aria-labelledby={casesHeadingId}>
        <div className="debugger-cases-header">
          <h2 id={casesHeadingId} className="debugger-section-title">
            Problems
          </h2>
          {rows.length > 0 && (
            <div className="debugger-filter">
              <ContentSwitcher
                size="sm"
                selectedIndex={DEBUG_CASE_FILTERS.findIndex((entry) => entry.id === filter)}
                onChange={(selection) => {
                  const next = DEBUG_CASE_FILTERS.find((entry) => entry.id === selection.name);
                  if (next) setFilter(next.id);
                }}
                aria-label="Show problems"
              >
                {DEBUG_CASE_FILTERS.map((entry) => (
                  <Switch
                    key={entry.id}
                    name={entry.id}
                    text={`${entry.label} (${counts[entry.id]})`}
                  />
                ))}
              </ContentSwitcher>
            </div>
          )}
        </div>
        {rows.length === 0 ? (
          <p className="debugger-empty">
            {loading
              ? "Loading problems…"
              : "Nothing needs attention. Diagnose everything checks again now."}
          </p>
        ) : shown.length === 0 ? (
          <p className="debugger-empty">No problems match this view.</p>
        ) : (
          <TableContainer>
            <Table size="md" aria-labelledby={casesHeadingId} className="debugger-cases">
              <TableHead>
                <TableRow>
                  <TableExpandHeader aria-label="Show details" />
                  <TableHeader>Detected problem</TableHeader>
                  <TableHeader>Escalated to</TableHeader>
                  <TableHeader>Handled</TableHeader>
                  <TableHeader>Scheduled next</TableHeader>
                  <TableHeader>Retries</TableHeader>
                  <TableHeader>
                    <span className="cds--visually-hidden">Actions</span>
                  </TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((row) => {
                  const canNavigate = Boolean(onNavigate);
                  const actions =
                    row.kind === "loop"
                      ? debugLoopActions({ canNavigate })
                      : snapshot
                        ? debugCaseActions(row, snapshot, { now, busy, canNavigate })
                        : [];
                  const menuId = `debugger-actions-${row.id.replace(/[^\w-]/g, "-")}`;
                  return (
                    <Fragment key={row.id}>
                      <TableExpandRow
                        isExpanded={isExpanded(row.id)}
                        onExpand={() => toggle(row.id)}
                        aria-label={`Show details for ${row.title}`}
                        className={row.id === focusCaseId ? "debugger-focus-row" : undefined}
                      >
                        <TableCell>
                          <DetectedCell row={row} />
                        </TableCell>
                        <TableCell>
                          <EscalationCell row={row} />
                        </TableCell>
                        <TableCell>
                          <HandledCell
                            row={row}
                            {...(onNavigate ? { onNavigate } : {})}
                            actions={actions}
                          />
                        </TableCell>
                        <TableCell>
                          <p className="debugger-cell-main">{row.scheduled.text}</p>
                          {row.scheduled.at && (
                            <p className="debugger-case-meta">
                              {formatDateTime(row.scheduled.at)}, {row.scheduled.due}
                            </p>
                          )}
                          {row.scheduled.detail && (
                            <p className="debugger-case-meta">{row.scheduled.detail}</p>
                          )}
                        </TableCell>
                        <TableCell>
                          <p className="debugger-cell-main">{row.retries.repairs}</p>
                          <p className="debugger-case-meta">{row.retries.relay}</p>
                        </TableCell>
                        <TableCell className="cds--table-column-menu">
                          {actions.length > 0 && (
                            <OverflowMenu
                              id={menuId}
                              ariaLabel={`Actions for ${row.title}`}
                              iconDescription={`Actions for ${row.title}`}
                              enterDelayMs={400}
                              flipped
                              size="sm"
                            >
                              {actions.map((action) => (
                                <OverflowMenuItem
                                  key={action.id}
                                  itemText={action.label}
                                  disabled={action.disabled}
                                  hasDivider={action.id === "close"}
                                  onClick={() => perform(action, row)}
                                />
                              ))}
                            </OverflowMenu>
                          )}
                        </TableCell>
                      </TableExpandRow>
                      {isExpanded(row.id) && (
                        <TableExpandedRow colSpan={COLUMNS}>
                          {row.kind === "case" ? (
                            <CaseDetail
                              item={row.item}
                              repair={debugRepairAvailability(row.item, autonomy, now)}
                            />
                          ) : (
                            <LoopDetail loop={row.loop} />
                          )}
                        </TableExpandedRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </section>

      {autonomy && (
        <section className="debugger-section" aria-labelledby={autonomyHeadingId}>
          <h2 id={autonomyHeadingId} className="debugger-section-title">
            Automatic repairs
          </h2>
          <div className="debugger-autonomy">
            <div className="debugger-autonomy-item">
              <Toggle
                id="debugger-relay-escalation"
                size="sm"
                labelText="Hand unrepaired problems to Relay"
                labelA="Off"
                labelB="On"
                toggled={snapshot?.relayEscalation ?? false}
                disabled={busy}
                onToggle={(enabled) => onEscalation(enabled)}
              />
              <p className="debugger-case-meta">
                Code60 starts a Relay turn with a short brief, at most twice per problem and 12
                times a day. This uses your provider.{" "}
                {snapshot?.relayReady
                  ? "Relay is ready."
                  : "Relay is busy, stopped or not connected right now."}
              </p>
            </div>
            {(Object.keys(DEBUG_AUTONOMY) as DebugAutonomyDomain[]).map((domain) => (
              <div key={domain} className="debugger-autonomy-item">
                <Toggle
                  id={`debugger-autonomy-${domain}`}
                  size="sm"
                  labelText={DEBUG_AUTONOMY[domain].label}
                  labelA="Off"
                  labelB="On"
                  toggled={autonomy[domain]}
                  disabled={busy}
                  onToggle={(enabled) => onAutonomy(domain, enabled)}
                />
                <p className="debugger-case-meta">{DEBUG_AUTONOMY[domain].description}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}

/** Question 1: which problem, where, found by which check and when. */
function DetectedCell({ row }: { row: DebugProblemRow }) {
  return (
    <>
      <p className="debugger-cell-main">{row.title}</p>
      <p className="debugger-case-meta">
        {row.detected.area}. Detected by {row.detected.by}, {formatDateTime(row.detected.at)}.
      </p>
      {row.detected.detail && <p className="debugger-case-meta">{row.detected.detail}</p>}
    </>
  );
}

/** Question 2: everyone the case reached so far, with the current holder marked. */
function EscalationCell({ row }: { row: DebugProblemRow }) {
  const { trail, current, why, note } = row.escalation;
  if (!trail.length) {
    return (
      <>
        <p className="debugger-cell-main">Nobody yet</p>
        {!row.open && <p className="debugger-case-meta">It cleared before anyone acted.</p>}
      </>
    );
  }
  return (
    <>
      <ol className="debugger-trail" aria-label="Escalation path">
        {trail.map((holder) => (
          <li
            key={holder}
            className={holder === current ? "debugger-trail-current" : undefined}
            aria-current={holder === current ? "step" : undefined}
          >
            {DEBUG_HOLDER_LABELS[holder]}
          </li>
        ))}
      </ol>
      <p className="debugger-case-meta">
        {current ? `Now with ${DEBUG_HOLDER_LABELS[current]}` : "Nobody holds it now"}
        {why && current === "person" ? `. ${why}.` : "."}
      </p>
      {note && <p className="debugger-case-meta">{note}</p>}
    </>
  );
}

/** Question 3: whether the holder handled it, with the way to act when it waits on you. */
function HandledCell({
  row,
  actions,
  onNavigate,
}: {
  row: DebugProblemRow;
  actions: readonly DebugCaseAction[];
  onNavigate?(link: DebugDeepLink): void;
}) {
  const Icon = HANDLED_ICONS[row.handled.status];
  const time = debugRowTime(row.handled.at);
  const links = row.handled.status === "waiting" ? actions.filter((action) => action.link) : [];
  return (
    <>
      <p className={`debugger-cell-main debugger-handled debugger-handled-${row.handled.status}`}>
        <Icon size={16} aria-hidden="true" />
        <span>{row.handled.text}</span>
      </p>
      {time && (
        <p className="debugger-case-meta">
          {row.handled.status === "working" ? "Since" : "At"} {time}
        </p>
      )}
      {row.handled.question && <p className="debugger-question">{row.handled.question}</p>}
      {links.length > 0 && onNavigate && (
        <p className="debugger-handled-links">
          {links.map((action) => (
            <Link
              key={action.id}
              inline
              href="#"
              aria-label={`${action.label} for ${row.title}`}
              onClick={(event) => {
                event.preventDefault();
                if (action.link) onNavigate(action.link);
              }}
            >
              {action.label}
            </Link>
          ))}
        </p>
      )}
    </>
  );
}

function CaseDetail({
  item,
  repair,
}: {
  item: DebugCase;
  repair: ReturnType<typeof debugRepairAvailability>;
}) {
  return (
    <div className="debugger-case-detail">
      {item.question && (
        <p>
          {DEBUG_PERSON_REASON_LABELS[item.question.reason]}: {item.question.text}
        </p>
      )}
      {repair.repairId && (
        <p>
          Repair: {DEBUG_REPAIRS[repair.repairId].label}.{" "}
          {repair.available ? "Repair now runs it and checks again." : repair.reason}
        </p>
      )}
      {item.remedy === "automatic" && !repair.repairId ? (
        <p>
          Code60 repairs this automatically during Maintenance. Check again after the next sweep.
        </p>
      ) : (
        item.remedy === "guided" && item.howToFix && <p>{item.howToFix}</p>
      )}
      {item.runbook && (
        <p>
          Runbook: {DEBUG_RUNBOOKS[item.runbook]} ({item.runbook})
        </p>
      )}
      <ol className="debugger-timeline" aria-label="What happened">
        {debugCaseTimeline(item).map((entry) => (
          <li key={`${entry.at}:${entry.text}`}>
            <time dateTime={entry.at}>{formatDateTime(entry.at)}</time> {entry.text}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A live workflow loop's details: where it stands and what happens if it runs out. */
function LoopDetail({ loop }: { loop: DebugLoop }) {
  return (
    <div className="debugger-case-detail">
      <p>
        The workflow engine repairs this task on its own: the verifier sends rejected work back to
        the same worker for a repair pass, and once repair passes run out it starts the task again
        in a fresh session. Nothing reaches Relay or you while either is left.
      </p>
      <p>If both run out, the workflow stops and comes back here as a failed workflow problem.</p>
      <p className="debugger-case-meta">
        Repairing since {formatDateTime(loop.since)}, last change {formatDateTime(loop.updatedAt)}.
      </p>
    </div>
  );
}

export function DebuggerPage({
  api,
  active,
  focusCaseId,
  onNotify,
  onNavigate,
}: {
  api: Pick<ApplicationClient, "debugger" | "onDebuggerChanged">;
  active: boolean;
  focusCaseId?: string | undefined;
  onNotify?(message: string, tone?: ToastTone): void;
  onNavigate?(link: DebugDeepLink): void;
}) {
  const visible = useDocumentVisible() && active;
  const [snapshot, setSnapshot] = useState<DebugSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; retry?: () => void } | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const generation = useRef(0);

  const accept = useCallback((next: DebugSnapshot) => {
    setSnapshot(next);
    setLastCheckedAt(Date.now());
    setLoading(false);
  }, []);

  const load = useCallback(async () => {
    if (!api.debugger) {
      setFailure({ message: "Could not reach the Debugger. Reload the page." });
      setLoading(false);
      return;
    }
    const owner = ++generation.current;
    try {
      const next = await api.debugger({ action: "snapshot" });
      if (owner !== generation.current) return;
      accept(next);
      setFailure(null);
    } catch (cause) {
      if (owner !== generation.current) return;
      setFailure({
        message: errorMessage(cause, "Could not load the Debugger."),
        retry: () => void load(),
      });
      setLoading(false);
    }
  }, [api, accept]);

  useEffect(() => {
    if (!visible) return;
    void load();
    const off = api.onDebuggerChanged?.(accept);
    return () => {
      generation.current++;
      off?.();
    };
  }, [api, visible, load, accept]);

  const run = useCallback(
    async (
      request: Parameters<NonNullable<ApplicationClient["debugger"]>>[0],
      fallback: string,
      done?: string,
    ) => {
      if (!api.debugger || busy) return;
      setBusy(true);
      setFailure(null);
      try {
        accept(await api.debugger(request));
        if (done) onNotify?.(done, "info");
      } catch (cause) {
        setFailure({
          message: errorMessage(cause, fallback),
          retry: () => void run(request, fallback, done),
        });
      } finally {
        setBusy(false);
      }
    },
    [api, busy, accept, onNotify],
  );

  return (
    <DebuggerView
      snapshot={snapshot}
      loading={loading}
      busy={busy}
      failure={failure}
      lastCheckedAt={lastCheckedAt}
      focusCaseId={focusCaseId}
      onRefresh={() => void load()}
      onDiagnose={() =>
        void run({ action: "diagnose" }, "Could not diagnose Code60.", "Diagnosis finished.")
      }
      onRecheck={(caseId) =>
        void run({ action: "recheck", caseId }, "Could not check this problem again.")
      }
      onClose={(caseId) => void run({ action: "close", caseId }, "Could not close this case.")}
      onRepair={(caseId) =>
        void run({ action: "repair", caseId }, "Could not repair this problem.")
      }
      onAutonomy={(domain, enabled) =>
        void run({ action: "autonomy", domain, enabled }, "Could not change automatic repairs.")
      }
      onEscalate={(caseId) =>
        void run(
          { action: "escalate", caseId },
          "Could not hand this problem to Relay.",
          "Relay will pick this up when it is idle.",
        )
      }
      onEscalation={(enabled) =>
        void run({ action: "escalation", enabled }, "Could not change Relay escalation.")
      }
      {...(onNavigate ? { onNavigate } : {})}
    />
  );
}
