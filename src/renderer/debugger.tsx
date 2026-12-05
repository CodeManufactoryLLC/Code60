import { Chat, Launch, Renew, Tools } from "@carbon/icons-react";
import {
  ActionableNotification,
  Button,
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
  Tag,
  Toggle,
} from "@carbon/react";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type ApplicationClient,
  DEBUG_AUTONOMY,
  DEBUG_NEXT_LABELS,
  DEBUG_OWNER_LABELS,
  DEBUG_PERSON_REASON_LABELS,
  DEBUG_REPAIRS,
  DEBUG_RESOLUTION_LABELS,
  DEBUG_RUNBOOKS,
  DEBUG_SUBJECT_LABELS,
  type DebugAutonomyDomain,
  type DebugCase,
  type DebugDeepLink,
  type DebugMetrics,
  type DebugRepairAttempt,
  type DebugSnapshot,
  type DebugSymptom,
  debugRepairAvailability,
  HEALTH_STATUS_LABELS,
} from "../bridge/index.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import type { ToastTone } from "./overlays.js";
import { PageTitle } from "./page-title.js";
import { RefreshAction } from "./refresh-action.js";
import { useDocumentVisible } from "./use-document-visible.js";

/** "4 min", "2 h 5 min", "3 d 4 h"; "None yet" before anything has resolved. */
export function formatDebugMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return "None yet";
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole} min`;
  const days = Math.floor(whole / 1440);
  const hours = Math.floor((whole % 1440) / 60);
  if (days > 0) return hours ? `${days} d ${hours} h` : `${days} d`;
  const rest = whole % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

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

/** Plain words for one observed symptom: where it came from and how bad it was. */
export function describeDebugSymptom(symptom: DebugSymptom): string {
  if (symptom.source === "health-check")
    return `Health Check: ${HEALTH_STATUS_LABELS[symptom.status]}. ${symptom.summary}`;
  if (symptom.source === "event") return `Reported when it failed. ${symptom.summary}`;
  const severity =
    symptom.severity === "info" ? "Note" : symptom.severity === "warning" ? "Warning" : "Error";
  return `Maintenance: ${severity}. ${symptom.summary}`;
}

const ATTEMPT_LABELS: Readonly<Record<DebugRepairAttempt["outcome"], string>> = {
  resolved: "Fixed",
  unresolved: "Did not fix it",
  refused: "Switched off",
  failed: "Failed",
};

/** One repair attempt in plain words: when, who started it, and what came of it. */
export function describeDebugAttempt(attempt: DebugRepairAttempt): string {
  const who =
    attempt.trigger === "person" ? "a person" : attempt.trigger === "relay" ? "Relay" : "Code60";
  return `${formatDateTime(attempt.startedAt)}, started by ${who}: ${ATTEMPT_LABELS[attempt.outcome]}. ${attempt.summary}`;
}

const RELAY_LINK: DebugDeepLink = { kind: "relay", id: "relay", label: "Relay" };

export interface DebugLadderView {
  /** Who holds the case now. */
  owner: string;
  tone: "blue" | "green" | "purple" | "red";
  /** The one next step and its time, or the question for a person. */
  next: string;
}

/** Who holds an open case and the one thing that happens next, in plain words. */
export function describeDebugLadder(item: DebugCase, inRepair: boolean): DebugLadderView {
  if (inRepair) return { owner: "Repairing", tone: "blue", next: "Code60 is running a repair." };
  const owner = item.owner ?? "supervisor";
  if (owner === "person") {
    const reason = item.question ? `${DEBUG_PERSON_REASON_LABELS[item.question.reason]}: ` : "";
    return {
      owner: DEBUG_OWNER_LABELS.person,
      tone: "red",
      next: `${reason}${item.question?.text ?? item.howToFix ?? "Open the details for the next step."}`,
    };
  }
  const step = item.next
    ? `${DEBUG_NEXT_LABELS[item.next.action]} by ${formatDateTime(item.next.by)}.`
    : "Code60 will place this on its next pass.";
  return {
    owner: DEBUG_OWNER_LABELS[owner],
    tone: owner === "relay" ? "purple" : "green",
    next: step,
  };
}

/** Whether a person may hand this case to Relay now, and if not, why the button is disabled. */
export function debugEscalateAvailability(
  item: Pick<DebugCase, "owner" | "floor" | "next">,
  snapshot: Pick<DebugSnapshot, "relayEscalation">,
): { available: boolean; reason?: string } {
  if (item.floor) return { available: false, reason: "Relay cannot do this step for you." };
  if (!snapshot.relayEscalation)
    return { available: false, reason: "Turn on Relay escalation to hand this to Relay." };
  if (item.owner === "relay") return { available: false, reason: "Relay already has this." };
  return { available: true };
}

function caseSubject(item: DebugCase): string {
  return DEBUG_SUBJECT_LABELS[item.subject.kind];
}

function minutesBetween(start: string, end: string | undefined): number | null {
  if (!end) return null;
  return Math.max(0, (Date.parse(end) - Date.parse(start)) / 60_000);
}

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
  const openHeadingId = useId();
  const historyHeadingId = useId();
  const autonomyHeadingId = useId();
  const autonomy = snapshot?.autonomy ?? null;
  const repairing = new Set(snapshot?.repairing ?? []);
  const now = new Date();
  const diagnosing = snapshot?.diagnosing ?? false;
  const open = snapshot?.open ?? [];
  const history = snapshot?.history ?? [];
  const waiting = open.filter((item) => item.owner === "person");
  const waitingHeadingId = useId();
  const isExpanded = (id: string) => expanded.has(id) || id === focusCaseId;
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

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

      {waiting.length > 0 && (
        <section className="debugger-section" aria-labelledby={waitingHeadingId}>
          <h2 id={waitingHeadingId} className="debugger-section-title">
            Waiting on you
          </h2>
          <p className="debugger-section-intro">
            Code60 and Relay could not finish these without you. Each one closes by itself once the
            problem is gone.
          </p>
          <ul className="debugger-waiting">
            {waiting.map((item) => {
              const ladder = describeDebugLadder(item, false);
              const fromRelay = (item.relay?.briefs ?? 0) > 0;
              return (
                <li key={item.id} className="debugger-waiting-item">
                  <p className="debugger-waiting-title">{item.title}</p>
                  <p>{ladder.next}</p>
                  <div className="debugger-row-actions">
                    {fromRelay && onNavigate && (
                      <Button
                        kind="primary"
                        size="sm"
                        renderIcon={Chat}
                        aria-label={`Open Relay about ${item.title}`}
                        onClick={() => onNavigate(RELAY_LINK)}
                      >
                        Open Relay
                      </Button>
                    )}
                    {item.link && onNavigate && item.link.kind !== "relay" && (
                      <Button
                        kind={fromRelay ? "tertiary" : "primary"}
                        size="sm"
                        renderIcon={Launch}
                        aria-label={`Open ${item.link.label} for ${item.title}`}
                        onClick={() => item.link && onNavigate(item.link)}
                      >
                        {item.link.label}
                      </Button>
                    )}
                    <Button
                      kind="ghost"
                      size="sm"
                      renderIcon={Renew}
                      disabled={busy}
                      aria-label={`I fixed it, check again: ${item.title}`}
                      onClick={() => onRecheck(item.id)}
                    >
                      I fixed it, check again
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="debugger-section" aria-labelledby={openHeadingId}>
        <h2 id={openHeadingId} className="debugger-section-title">
          Open problems
        </h2>
        {open.length === 0 ? (
          <p className="debugger-empty">
            {loading
              ? "Loading problems…"
              : "Nothing needs attention. Diagnose everything checks again now."}
          </p>
        ) : (
          <TableContainer>
            <Table size="md" aria-labelledby={openHeadingId}>
              <TableHead>
                <TableRow>
                  <TableExpandHeader aria-label="Show details" />
                  <TableHeader>Problem</TableHeader>
                  <TableHeader>Area</TableHeader>
                  <TableHeader>What happens next</TableHeader>
                  <TableHeader>Last seen</TableHeader>
                  <TableHeader>
                    <span className="cds--visually-hidden">Actions</span>
                  </TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {open.map((item) => {
                  const repair = debugRepairAvailability(item, autonomy, now);
                  const inRepair = repairing.has(item.id);
                  const ladder = describeDebugLadder(item, inRepair);
                  const escalate = snapshot
                    ? debugEscalateAvailability(item, snapshot)
                    : { available: false };
                  return (
                    <Fragment key={item.id}>
                      <TableExpandRow
                        isExpanded={isExpanded(item.id)}
                        onExpand={() => toggle(item.id)}
                        aria-label={`Show details for ${item.title}`}
                        className={item.id === focusCaseId ? "debugger-focus-row" : undefined}
                      >
                        <TableCell>{item.title}</TableCell>
                        <TableCell>{caseSubject(item)}</TableCell>
                        <TableCell>
                          <Tag size="sm" type={ladder.tone}>
                            {ladder.owner}
                          </Tag>
                          <p className="debugger-case-meta">{ladder.next}</p>
                        </TableCell>
                        <TableCell>
                          {formatDateTime(item.symptoms[0]?.observedAt ?? item.updatedAt)}
                        </TableCell>
                        <TableCell>
                          <div className="debugger-row-actions">
                            {repair.repairId && (
                              <Button
                                kind="ghost"
                                size="sm"
                                renderIcon={Tools}
                                disabled={busy || inRepair || !repair.available}
                                aria-label={`Repair now: ${item.title}`}
                                onClick={() => onRepair(item.id)}
                              >
                                {inRepair ? "Repairing…" : "Repair now"}
                              </Button>
                            )}
                            <Button
                              kind="ghost"
                              size="sm"
                              renderIcon={Renew}
                              disabled={busy}
                              aria-label={`Check again: ${item.title}`}
                              onClick={() => onRecheck(item.id)}
                            >
                              Check again
                            </Button>
                            <Button
                              kind="ghost"
                              size="sm"
                              renderIcon={Chat}
                              disabled={busy || !escalate.available}
                              title={escalate.reason}
                              aria-label={`Ask Relay: ${item.title}`}
                              onClick={() => onEscalate(item.id)}
                            >
                              Ask Relay
                            </Button>
                            {item.link && onNavigate && (
                              <Button
                                kind="ghost"
                                size="sm"
                                renderIcon={Launch}
                                aria-label={`Open ${item.link.label}`}
                                onClick={() => item.link && onNavigate(item.link)}
                              >
                                {item.link.label}
                              </Button>
                            )}
                            <Button
                              kind="ghost"
                              size="sm"
                              disabled={busy}
                              aria-label={`Close case: ${item.title}`}
                              onClick={() => onClose(item.id)}
                            >
                              Close case
                            </Button>
                          </div>
                        </TableCell>
                      </TableExpandRow>
                      {isExpanded(item.id) && (
                        <TableExpandedRow colSpan={6}>
                          <CaseDetail item={item} repair={repair} />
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

      <section className="debugger-section" aria-labelledby={historyHeadingId}>
        <h2 id={historyHeadingId} className="debugger-section-title">
          Recently resolved
        </h2>
        {history.length === 0 ? (
          <p className="debugger-empty">No resolved problems yet.</p>
        ) : (
          <TableContainer>
            <Table size="md" aria-labelledby={historyHeadingId}>
              <TableHead>
                <TableRow>
                  <TableHeader>Problem</TableHeader>
                  <TableHeader>Area</TableHeader>
                  <TableHeader>How it was resolved</TableHeader>
                  <TableHeader>Resolved</TableHeader>
                  <TableHeader>Time to resolve</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {history.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>{item.title}</TableCell>
                    <TableCell>{caseSubject(item)}</TableCell>
                    <TableCell>
                      {item.resolution ? DEBUG_RESOLUTION_LABELS[item.resolution] : "Resolved"}
                    </TableCell>
                    <TableCell>{formatDateTime(item.resolvedAt ?? item.updatedAt)}</TableCell>
                    <TableCell>
                      {formatDebugMinutes(minutesBetween(item.openedAt, item.resolvedAt))}
                    </TableCell>
                  </TableRow>
                ))}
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
          <p className="debugger-section-intro">
            Code60 runs these repairs on its own and checks afterwards. Each one loses nothing. The
            same switches appear on the Heartbeat page. When a repair does not help, or there is
            none, Code60 hands the problem to Relay before it asks you.
          </p>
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
      {item.relay?.briefs ? (
        <p className="debugger-case-meta">
          Relay was briefed {item.relay.briefs === 1 ? "once" : `${item.relay.briefs} times`}
          {item.relay.briefedAt ? `, last ${formatDateTime(item.relay.briefedAt)}` : ""}.
        </p>
      ) : null}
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
      <p className="debugger-case-meta">
        Opened {formatDateTime(item.openedAt)} by{" "}
        {item.trigger === "person" ? "a person" : "Code60's checks"}.
      </p>
      <ul className="debugger-symptoms" aria-label="What was observed">
        {item.symptoms.map((symptom) => (
          <li key={`${symptom.observedAt}:${symptom.summary}`}>
            {formatDateTime(symptom.observedAt)}: {describeDebugSymptom(symptom)}
          </li>
        ))}
      </ul>
      {item.attempts?.length ? (
        <ul className="debugger-symptoms" aria-label="Repair attempts">
          {item.attempts.map((attempt) => (
            <li key={attempt.startedAt}>{describeDebugAttempt(attempt)}</li>
          ))}
        </ul>
      ) : null}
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
