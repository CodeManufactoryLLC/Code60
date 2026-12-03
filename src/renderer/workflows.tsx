import {
  Tab,
  TabList,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabPanel,
  TabPanels,
  Tabs,
} from "@carbon/react";
import { useEffect, useRef, useState } from "react";
import type {
  ApplicationClient,
  WorkflowEvent,
  WorkflowList,
  WorkflowRead,
  WorkflowRecord,
  WorkflowRequest,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { PageTitle } from "./page-title.js";
import { RefreshAction } from "./refresh-action.js";
import { observeServiceStatusPolling } from "./service-status-polling.js";
import {
  advanceWorkflowClock,
  emptyWorkflowClock,
  retainWorkflowActivity,
} from "./workflow-activity.js";
import { WorkflowForm } from "./workflow-form.js";
import { statusLabel, WorkflowPlayer } from "./workflow-player.js";

export function WorkflowsPage({
  api,
  active,
  paused,
  providerReady,
  requestedWorkflow,
  onProvider,
}: {
  api: ApplicationClient;
  active: boolean;
  paused: boolean;
  providerReady: boolean;
  requestedWorkflow?: { id: string; nonce: number } | null;
  onProvider(): void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState(0);
  const [template, setTemplate] = useState<WorkflowRecord>();
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!requestedWorkflow) return;
    setCreating(false);
    setTemplate(undefined);
    setView(1);
    setSelected(requestedWorkflow.id);
  }, [requestedWorkflow]);
  const [list, setList] = useState<WorkflowList | null>(null);
  const [detail, setDetail] = useState<WorkflowRead | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [activity, setActivity] = useState({
    events: [] as WorkflowEvent[],
    trimmed: false,
    clock: emptyWorkflowClock,
  });
  const retained = useRef(activity);
  const owner = useRef(0);
  const delay = useRef(2000);
  const refresh = useRef<(fresh?: boolean) => Promise<void>>(async () => {});
  const record = detail?.record.id === selected ? detail.record : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing the selected workflow resets its private activity cursor and detail.
  useEffect(() => {
    retained.current = { events: [], trimmed: false, clock: emptyWorkflowClock };
    setActivity(retained.current);
    setDetail(null);
    setActionError("");
  }, [selected]);

  useEffect(() => {
    const epoch = ++owner.current;
    let flight: Promise<void> | undefined;
    const owns = () => active && epoch === owner.current;
    const read = async () => {
      if (!owns() || document.hidden) return;
      try {
        const listing = (await api.workflow({ action: "list" })) as WorkflowList;
        if (!owns()) return;
        setList(listing);
        setLastCheckedAt(Date.now());
        const next = selected
          ? ((await api.workflow({ action: "read", id: selected })) as WorkflowRead)
          : null;
        if (!owns()) return;
        setDetail(next);
        if (next?.record.snapshot && selected) {
          const snapshot = next.record.snapshot;
          for (
            let page = 0;
            page < 4 && retained.current.clock.cursor < snapshot.eventCursor;
            page++
          ) {
            const after = retained.current.clock.cursor;
            const result = (await api.workflow({ action: "events", id: selected, after })) as {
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
          setError(errorMessage(cause, "Could not refresh workflows."));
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
  }, [api, active, selected]);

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

  const showHistory = () => {
    setCreating(false);
    setSelected(null);
    setView(1);
  };

  const providerName = (id: string | undefined) => {
    if (!id) return "Default";
    return list?.providers.find((provider) => provider.id === id)?.name ?? id;
  };

  const openNewWorkflow = () => {
    setTemplate(undefined);
    setCreating(true);
  };
  const newWorkflow = (
    <AppButton className="primary" disabled={!!busy} onClick={openNewWorkflow}>
      New workflow
    </AppButton>
  );

  return (
    <section className="workflows-page" aria-label="Workflows">
      <PageTitle
        page="workflows"
        actionBarItems={
          !creating || selected ? (
            <>
              {selected && (
                <AppButton variant="quiet" onClick={showHistory}>
                  Workflow history
                </AppButton>
              )}
              {!creating && (
                <RefreshAction
                  lastCheckedAt={lastCheckedAt}
                  disabled={!!busy}
                  onRefresh={() => {
                    setActionError("");
                    void refresh.current();
                  }}
                />
              )}
            </>
          ) : undefined
        }
        primaryAction={
          !creating && !selected && view === 0 && list?.entries.length
            ? {
                id: "workflows-new",
                label: "New workflow",
                disabled: !!busy,
                run: openNewWorkflow,
              }
            : undefined
        }
      >
        {creating ? "New workflow" : record ? record.name : "Workflows"}
      </PageTitle>
      <div className="workflow-content">
        {error && (
          <ErrorNotice
            title="Could not refresh. The last verified state is kept."
            message={error}
          />
        )}
        {actionError && !record && <ErrorNotice message={actionError} />}
        {creating ? (
          <WorkflowForm
            initialDefinition={template?.definition}
            providers={list?.providers ?? []}
            defaultProvider={list?.defaultProvider ?? null}
            api={api}
            active={active}
            providerReady={providerReady}
            onProvider={onProvider}
            onClose={() => {
              setCreating(false);
              setTemplate(undefined);
              setView(0);
            }}
            onCreated={(entry) => {
              setCreating(false);
              setSelected(entry.id);
            }}
          />
        ) : record && detail ? (
          <WorkflowPlayer
            key={record.id}
            api={api}
            record={record}
            providerLabel={providerName(record.snapshot?.provider ?? record.definition.provider)}
            active={active}
            polling={!paused}
            connected={!error}
            actionError={actionError}
            activity={activity}
            busy={busy}
            act={act}
          />
        ) : (
          !selected && (
            <Tabs selectedIndex={view} onChange={({ selectedIndex }) => setView(selectedIndex)}>
              <TabList aria-label="Workflow views">
                <Tab>Definitions</Tab>
                <Tab>Execution history</Tab>
              </TabList>
              <TabPanels>
                {["Definitions", "Execution history"].map((label, index) => (
                  <TabPanel key={label}>
                    <nav
                      className="workflow-history"
                      aria-label={index ? "Workflow history" : "Workflow definitions"}
                    >
                      {!list && !error && <p role="status">Loading workflows…</p>}
                      {list && !list.entries.length && (
                        <section className="workflow-empty">
                          <h2>{index ? "No workflow executions yet" : "No saved workflows"}</h2>
                          {index === 0 && (
                            <p>
                              Create a workflow to define the tasks and checks for a repository.
                            </p>
                          )}
                          {index === 0 && newWorkflow}
                          {index === 1 && (
                            <AppButton onClick={() => setView(0)}>Open definitions</AppButton>
                          )}
                        </section>
                      )}
                      {list && list.entries.length > 0 && (
                        <Table size="md" aria-label={label}>
                          <TableHead>
                            <TableRow>
                              <TableHeader>Workflow</TableHeader>
                              <TableHeader>Origin</TableHeader>
                              <TableHeader>Provider</TableHeader>
                              <TableHeader>{index ? "Started" : "Repository"}</TableHeader>
                              <TableHeader>{index ? "Status" : "Tasks"}</TableHeader>
                              {!index && <TableHeader>Action</TableHeader>}
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {list.entries
                              .slice()
                              .reverse()
                              .map((entry) => (
                                <TableRow key={entry.id}>
                                  <TableCell>
                                    {index ? (
                                      <AppButton
                                        variant="quiet"
                                        onClick={() => setSelected(entry.id)}
                                      >
                                        {entry.name}
                                      </AppButton>
                                    ) : (
                                      entry.name
                                    )}
                                  </TableCell>
                                  <TableCell>
                                    {entry.origin?.kind === "scheduled" ? "Scheduled" : "Manual"}
                                  </TableCell>
                                  <TableCell>
                                    {providerName(
                                      entry.snapshot?.provider ?? entry.definition.provider,
                                    )}
                                  </TableCell>
                                  <TableCell>
                                    {index ? formatDateTime(entry.createdAt) : entry.repository}
                                  </TableCell>
                                  <TableCell>
                                    {index
                                      ? entry.stopPending
                                        ? "Stop acknowledgement pending"
                                        : statusLabel(entry.snapshot?.status ?? entry.state)
                                      : entry.definition.tasks.length}
                                  </TableCell>
                                  {!index && (
                                    <TableCell>
                                      <AppButton
                                        disabled={!!busy}
                                        aria-label={`Edit a copy of ${entry.name}`}
                                        onClick={() => {
                                          setTemplate(entry);
                                          setCreating(true);
                                        }}
                                      >
                                        Edit a copy
                                      </AppButton>
                                    </TableCell>
                                  )}
                                </TableRow>
                              ))}
                          </TableBody>
                        </Table>
                      )}
                    </nav>
                  </TabPanel>
                ))}
              </TabPanels>
            </Tabs>
          )
        )}
      </div>
    </section>
  );
}
