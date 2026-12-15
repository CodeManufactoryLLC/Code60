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
  Tag,
} from "@carbon/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  ApplicationClient,
  WorkflowDraftRecord,
  WorkflowEvent,
  WorkflowList,
  WorkflowRead,
  WorkflowRecord,
  WorkflowRequest,
  WorkflowTemplate,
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
import { WorkflowSpecLink, type WorkflowSpecs } from "./workflow-spec-link.js";
import { WorkflowTemplateEditor } from "./workflow-template-editor.js";
import {
  readWorkflowTemplates,
  type WorkflowDraftRequest,
  type WorkflowPageRequest,
  type WorkflowTemplateDraft,
  workflowOriginLabel,
  workflowsPageActions,
} from "./workflow-template-form.js";
import { workflowRoleSummary } from "./workflow-wizard.js";

export function WorkflowsPage({
  api,
  active,
  paused,
  providerReady,
  requestedWorkflow,
  onProvider,
  specs,
  assistant,
}: {
  api: ApplicationClient;
  active: boolean;
  paused: boolean;
  providerReady: boolean;
  requestedWorkflow?: WorkflowPageRequest | null;
  onProvider(): void;
  /** Opens the spec a workflow builds; absent without a database. */
  specs?: WorkflowSpecs | undefined;
  /** The open workflow's assistant, which shows in the Ask drawer; nothing renders in place. */
  assistant?: ((workflow: Pick<WorkflowRecord, "id" | "repository">) => ReactNode) | undefined;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState(0);
  /** A past workflow whose definition seeds the wizard ("Edit a copy"). */
  const [template, setTemplate] = useState<WorkflowRecord>();
  /** The saved template the wizard is running. */
  const [using, setUsing] = useState<WorkflowTemplate>();
  const [editing, setEditing] = useState<{
    saved?: WorkflowTemplate;
    initial: WorkflowTemplateDraft;
  } | null>(null);
  const [templates, setTemplates] = useState<WorkflowTemplate[] | null>(null);
  const [templatesError, setTemplatesError] = useState("");
  const [creating, setCreating] = useState(false);
  /** Tasks another page wrote, seeding the wizard until it closes. */
  const [seed, setSeed] = useState<WorkflowDraftRequest>();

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
        // Templates live in their own file; a problem there must not hide workflow history.
        const saved = await readWorkflowTemplates(api);
        if (!owns()) return;
        if ("templates" in saved) setTemplates(saved.templates);
        setTemplatesError("error" in saved ? saved.error : "");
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
    setEditing(null);
    setSelected(null);
    setView(1);
  };

  const providerName = (id: string | undefined) => {
    if (!id) return "Default";
    return list?.providers.find((provider) => provider.id === id)?.name ?? id;
  };

  const actions = workflowsPageActions({
    setSeed,
    setActionError,
    setUsing,
    setCopied: setTemplate,
    setCreating,
    setEditing,
    setView,
    setSelected,
    act,
    refresh: () => refresh.current(true),
    findDraft: async (draftId) => {
      const listing = (await api.workflow({ action: "list" })) as WorkflowList;
      return listing.drafts?.find((draft) => draft.id === draftId);
    },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Runs once per request; the actions only call state setters.
  useEffect(() => {
    if (requestedWorkflow) actions.requested(requestedWorkflow);
  }, [requestedWorkflow]);
  const newTemplate = (
    <AppButton disabled={!!busy} onClick={actions.newTemplate}>
      New template
    </AppButton>
  );
  const newWorkflow = (
    <AppButton className="primary" disabled={!!busy} onClick={actions.newWorkflow}>
      New workflow
    </AppButton>
  );

  return (
    <section className="workflows-page" aria-label="Workflows">
      <PageTitle
        page="workflows"
        actionBarItems={
          (!creating && !editing) || selected ? (
            <>
              {selected && (
                <AppButton variant="quiet" onClick={showHistory}>
                  Workflow history
                </AppButton>
              )}
              {selected && specs && <WorkflowSpecLink workflowId={selected} specs={specs} />}
              {!creating && !editing && (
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
          !creating && !editing && !selected
            ? {
                id: "workflows-new",
                label: "New workflow",
                disabled: !!busy,
                run: actions.newWorkflow,
              }
            : undefined
        }
      >
        {creating
          ? (using?.name ?? "New workflow")
          : editing
            ? editing.saved
              ? "Edit template"
              : "New template"
            : record
              ? record.name
              : "Workflows"}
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
            key={seed ? `draft:${seed.nonce}` : (using?.id ?? template?.id ?? "new")}
            initialDefinition={seed?.draft ?? template?.definition}
            project={seed?.project}
            draftId={seed?.draftId}
            template={using}
            providers={list?.providers ?? []}
            defaultProvider={list?.defaultProvider ?? null}
            api={api}
            active={active}
            providerReady={providerReady}
            onProvider={onProvider}
            onClose={() => {
              setSeed(undefined);
              actions.closeForm();
            }}
            onCreated={(created) => actions.created(created, seed)}
          />
        ) : editing ? (
          <WorkflowTemplateEditor
            api={api}
            saved={editing.saved}
            initial={editing.initial}
            onClose={actions.closeEditor}
            onSaved={actions.templateSaved}
          />
        ) : record && detail ? (
          <>
            {assistant?.(record)}
            <WorkflowPlayer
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
              )}
              active={active}
              polling={!paused}
              connected={!error}
              actionError={actionError}
              activity={activity}
              busy={busy}
              act={act}
            />
          </>
        ) : (
          !selected && (
            <Tabs selectedIndex={view} onChange={({ selectedIndex }) => setView(selectedIndex)}>
              <TabList aria-label="Workflow views">
                <Tab>Templates</Tab>
                <Tab>Execution history</Tab>
              </TabList>
              <TabPanels>
                <TabPanel>
                  <nav className="workflow-history" aria-label="Workflow templates">
                    {templatesError && <ErrorNotice message={templatesError} />}
                    {!templates && !templatesError && !error && (
                      <p role="status">Loading templates…</p>
                    )}
                    {templates && !templates.length && (
                      <section className="workflow-empty">
                        <h2>No templates yet</h2>
                        <p>
                          A template is a workflow you run often, with blanks to fill in each time.
                          Write one here, or choose Save as template on a past workflow.
                        </p>
                        <div className="workflow-actions">{newTemplate}</div>
                      </section>
                    )}
                    {templates && templates.length > 0 && (
                      <>
                        <div className="workflow-task-list-bar">{newTemplate}</div>
                        <Table size="md" aria-label="Templates">
                          <TableHead>
                            <TableRow>
                              <TableHeader>Template</TableHeader>
                              <TableHeader>Parameters</TableHeader>
                              <TableHeader>Tasks</TableHeader>
                              <TableHeader>Last repository</TableHeader>
                              <TableHeader>Updated</TableHeader>
                              <TableHeader>Action</TableHeader>
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {templates.map((entry) => (
                              <WorkflowTemplateRow
                                key={entry.id}
                                entry={entry}
                                busy={!!busy}
                                row={actions.template(entry)}
                              />
                            ))}
                          </TableBody>
                        </Table>
                      </>
                    )}
                  </nav>
                </TabPanel>
                <TabPanel>
                  <nav className="workflow-history" aria-label="Workflow history">
                    {!list && !error && <p role="status">Loading workflows…</p>}
                    {list?.drafts && list.drafts.length > 0 && (
                      <Table size="md" aria-label="Drafts">
                        <TableHead>
                          <TableRow>
                            <TableHeader>Draft</TableHeader>
                            <TableHeader>Origin</TableHeader>
                            <TableHeader>Tasks</TableHeader>
                            <TableHeader>Updated</TableHeader>
                            <TableHeader>Action</TableHeader>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {list.drafts.map((draft) => (
                            <WorkflowDraftRow
                              key={draft.id}
                              draft={draft}
                              busy={!!busy}
                              row={actions.draft(draft)}
                            />
                          ))}
                        </TableBody>
                      </Table>
                    )}
                    {list && !list.entries.length && (
                      <section className="workflow-empty">
                        <h2>No workflow executions yet</h2>
                        <p>Create a workflow to define the tasks and checks for a repository.</p>
                        {newWorkflow}
                      </section>
                    )}
                    {list && list.entries.length > 0 && (
                      <Table size="md" aria-label="Execution history">
                        <TableHead>
                          <TableRow>
                            <TableHeader>Workflow</TableHeader>
                            <TableHeader>Origin</TableHeader>
                            <TableHeader>Provider</TableHeader>
                            <TableHeader>Started</TableHeader>
                            <TableHeader>Status</TableHeader>
                            <TableHeader>Action</TableHeader>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {list.entries
                            .slice()
                            .reverse()
                            .map((entry) => (
                              <WorkflowHistoryRow
                                key={entry.id}
                                entry={entry}
                                busy={!!busy}
                                provider={providerName(
                                  entry.snapshot?.provider ?? entry.definition.provider,
                                )}
                                row={actions.record(entry)}
                              />
                            ))}
                        </TableBody>
                      </Table>
                    )}
                  </nav>
                </TabPanel>
              </TabPanels>
            </Tabs>
          )
        )}
      </div>
    </section>
  );
}

type PageActions = ReturnType<typeof workflowsPageActions>;

export function WorkflowTemplateRow({
  entry,
  busy,
  row,
}: {
  entry: WorkflowTemplate;
  busy: boolean;
  row: ReturnType<PageActions["template"]>;
}) {
  return (
    <TableRow>
      <TableCell>{entry.name}</TableCell>
      <TableCell>{entry.parameters.length}</TableCell>
      <TableCell>{entry.tasks.length}</TableCell>
      <TableCell>{entry.lastRepositoryLabel ?? "Not run yet"}</TableCell>
      <TableCell>{formatDateTime(entry.updatedAt)}</TableCell>
      <TableCell>
        <div className="workflow-actions">
          <AppButton
            variant="primary"
            disabled={busy}
            aria-label={`Use template ${entry.name}`}
            onClick={row.use}
          >
            Use
          </AppButton>
          <AppButton disabled={busy} aria-label={`Edit template ${entry.name}`} onClick={row.edit}>
            Edit
          </AppButton>
          <AppButton
            variant="quiet"
            disabled={busy}
            aria-label={`Delete template ${entry.name}`}
            onClick={row.remove}
          >
            Delete
          </AppButton>
        </div>
      </TableCell>
    </TableRow>
  );
}

/** A draft a chat saved and nobody has started: open it in the wizard, or delete it. */
export function WorkflowDraftRow({
  draft,
  busy,
  row,
}: {
  draft: WorkflowDraftRecord;
  busy: boolean;
  row: ReturnType<PageActions["draft"]>;
}) {
  const name = draft.definition.name;
  return (
    <TableRow>
      <TableCell>
        <AppButton variant="quiet" disabled={busy} onClick={row.open}>
          {name}
        </AppButton>
      </TableCell>
      <TableCell>
        <Tag size="sm" type="purple">
          Chat
        </Tag>
      </TableCell>
      <TableCell>{draft.definition.tasks.length}</TableCell>
      <TableCell>{formatDateTime(draft.updatedAt)}</TableCell>
      <TableCell>
        <div className="workflow-actions">
          <AppButton
            variant="primary"
            disabled={busy}
            aria-label={`Open draft ${name}`}
            onClick={row.open}
          >
            Open draft
          </AppButton>
          <AppButton
            variant="quiet"
            disabled={busy}
            aria-label={`Delete draft ${name}`}
            onClick={row.remove}
          >
            Delete
          </AppButton>
        </div>
      </TableCell>
    </TableRow>
  );
}

export function WorkflowHistoryRow({
  entry,
  busy,
  provider,
  row,
}: {
  entry: WorkflowRecord;
  busy: boolean;
  provider: string;
  row: ReturnType<PageActions["record"]>;
}) {
  return (
    <TableRow>
      <TableCell>
        <AppButton variant="quiet" onClick={row.open}>
          {entry.name}
        </AppButton>
      </TableCell>
      <TableCell>{workflowOriginLabel(entry)}</TableCell>
      <TableCell>{provider}</TableCell>
      <TableCell>{formatDateTime(entry.createdAt)}</TableCell>
      <TableCell>
        {entry.stopPending
          ? "Stop acknowledgement pending"
          : statusLabel(entry.snapshot?.status ?? entry.state)}
      </TableCell>
      <TableCell>
        <div className="workflow-actions">
          <AppButton disabled={busy} aria-label={`Edit a copy of ${entry.name}`} onClick={row.copy}>
            Edit a copy
          </AppButton>
          <AppButton
            disabled={busy}
            aria-label={`Save ${entry.name} as a template`}
            onClick={row.saveAsTemplate}
          >
            Save as template
          </AppButton>
        </div>
      </TableCell>
    </TableRow>
  );
}
