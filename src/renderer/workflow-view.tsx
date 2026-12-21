import { useEffect, useRef, useState } from "react";
import type {
  ApplicationClient,
  WorkflowEvent,
  WorkflowList,
  WorkflowRead,
  WorkflowRequest,
} from "../bridge/index.js";
import { isReviewRoundDecision } from "../bridge/index.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { observeServiceStatusPolling } from "./service-status-polling.js";
import {
  advanceWorkflowClock,
  emptyWorkflowClock,
  needsFactoryItem,
  type ReadWorkflowFactoryItem,
  retainWorkflowActivity,
  type WorkflowFactoryItem,
} from "./workflow-activity.js";
import { ReviewRoundDecision } from "./workflow-choices.js";
import { WorkflowPlayer } from "./workflow-player.js";
import { workflowRoleSummary } from "./workflow-roles.js";

/**
 * The full view of one workflow: its tasks, activity, what it waits on, and its controls such as
 * pause, resume and stop. It reads the workflow while shown, and again on each poll unless
 * polling is paused.
 */
export function WorkflowView({
  specView = false,
  ownerOnly = false,
  api,
  workflowId,
  active,
  paused,
  factoryItem,
  onOpenFactorySpec,
}: {
  specView?: boolean;
  ownerOnly?: boolean;
  api: ApplicationClient;
  workflowId: string;
  active: boolean;
  paused: boolean;
  /** Reads a Factory build's item, so an answered stop question shows as handed back. */
  factoryItem?: ReadWorkflowFactoryItem | undefined;
  /** Opens a spec's row on the Factory line. */
  onOpenFactorySpec?: ((specId: string) => void) | undefined;
}) {
  const [list, setList] = useState<WorkflowList | null>(null);
  const [item, setItem] = useState<WorkflowFactoryItem>();
  const readItem = useRef(factoryItem);
  readItem.current = factoryItem;
  const [detail, setDetail] = useState<WorkflowRead | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [activity, setActivity] = useState({
    events: [] as WorkflowEvent[],
    trimmed: false,
    clock: emptyWorkflowClock,
  });
  const retained = useRef(activity);
  const owner = useRef(0);
  const delay = useRef(2000);
  const refresh = useRef<(fresh?: boolean) => Promise<void>>(async () => {});
  const record = detail?.record.id === workflowId ? detail.record : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Another workflow resets its private activity cursor and detail.
  useEffect(() => {
    retained.current = { events: [], trimmed: false, clock: emptyWorkflowClock };
    setActivity(retained.current);
    setDetail(null);
    setItem(undefined);
    setActionError("");
  }, [workflowId]);

  useEffect(() => {
    const epoch = ++owner.current;
    let flight: Promise<void> | undefined;
    const owns = () => active && epoch === owner.current;
    const read = async () => {
      if (!owns() || document.hidden) return;
      try {
        // The list names each provider, which the player shows by name.
        if (!ownerOnly) {
          const listing = (await api.workflow({ action: "list" })) as WorkflowList;
          if (!owns()) return;
          setList(listing);
        }
        const next = (await api.workflow({ action: "read", id: workflowId })) as WorkflowRead;
        if (!owns()) return;
        setDetail(next);
        if (ownerOnly) {
          setError("");
          delay.current = 2000;
          return;
        }
        // Without its Factory item, an answered Factory build shows Completed.
        let shown: WorkflowFactoryItem | undefined;
        if (needsFactoryItem(next.record) && readItem.current)
          shown = await readItem.current(next.record).catch(() => undefined);
        if (!owns()) return;
        setItem(shown);
        const snapshot = next.record.snapshot;
        if (snapshot) {
          for (
            let page = 0;
            page < 4 && retained.current.clock.cursor < snapshot.eventCursor;
            page++
          ) {
            const after = retained.current.clock.cursor;
            const result = (await api.workflow({ action: "events", id: workflowId, after })) as {
              events: WorkflowEvent[];
            };
            if (!owns()) return;
            const events = result.events.filter((event) => event.sequence <= snapshot.eventCursor);
            if (!events.length) break;
            const window = retainWorkflowActivity(retained.current.events, events);
            retained.current = {
              events: window.events,
              trimmed: window.trimmed || retained.current.trimmed,
              clock: advanceWorkflowClock(
                retained.current.clock,
                events,
                next.record.definition.tasks.length,
              ),
            };
            setActivity(retained.current);
          }
        }
        setError("");
        delay.current = 2000;
      } catch (cause) {
        if (owns()) {
          setError(errorMessage(cause, "Could not read the workflow."));
          delay.current = Math.min(60000, delay.current * 2);
        }
      }
    };
    refresh.current = async (fresh = false) => {
      if (fresh && flight) await flight;
      if (!owns()) return;
      flight ??= read().finally(() => {
        flight = undefined;
      });
      await flight;
    };
    if (active) void refresh.current();
    return () => {
      owner.current++;
    };
  }, [api, active, workflowId, ownerOnly]);

  useEffect(() => {
    if (active && !paused)
      return observeServiceStatusPolling(
        () => refresh.current(),
        () => delay.current,
      );
  }, [active, paused]);

  const act = async (request: WorkflowRequest) => {
    if (busy) return false;
    const epoch = owner.current;
    setBusy(request.action);
    setActionError("");
    try {
      await api.workflow(request);
      if (owner.current !== epoch) return false;
      // A read that started before the action cannot establish its outcome.
      await refresh.current(true);
      return owner.current === epoch;
    } catch (cause) {
      if (owner.current === epoch) {
        setActionError(errorMessage(cause, "Could not complete the workflow action."));
        await refresh.current();
      }
      return false;
    } finally {
      setBusy("");
    }
  };

  if (ownerOnly) {
    const snapshot = record?.snapshot;
    if (
      !snapshot ||
      snapshot.budget?.extensionId ||
      (snapshot.status !== "needs_input" && snapshot.status !== "running")
    )
      return null;
    return (
      <>
        {actionError && <ErrorNotice message={actionError} />}
        {snapshot.decisions?.filter(isReviewRoundDecision).map((decision) => (
          <ReviewRoundDecision
            key={decision.id}
            workflowId={workflowId}
            decision={decision}
            disabled={!!busy || !!error || !!record?.stopPending}
            act={act}
          />
        ))}
      </>
    );
  }

  const providerName = (id: string | undefined) => {
    if (!id) return "Default";
    return list?.providers.find((provider) => provider.id === id)?.name ?? id;
  };

  return (
    <div className="workflow-content">
      {error && (
        <ErrorNotice
          title={record ? "Could not refresh. The last verified state is kept." : "Could not read."}
          message={error}
        />
      )}
      {!record && !error && <p role="status">Reading the workflow…</p>}
      {record && (
        <WorkflowPlayer
          specView={specView}
          key={record.id}
          api={api}
          record={record}
          providerLabel={providerName(record.snapshot?.provider ?? record.definition.provider)}
          roles={workflowRoleSummary(
            {
              ...record.definition,
              provider: record.snapshot?.provider ?? record.definition.provider,
            },
            providerName,
            record.verification?.skipIndependentVerification,
          )}
          active={active}
          polling={!paused}
          connected={!error}
          actionError={actionError}
          recordNote={detail?.note}
          activity={activity}
          busy={busy}
          act={act}
          factoryItem={item}
          onOpenFactorySpec={onOpenFactorySpec}
        />
      )}
    </div>
  );
}
