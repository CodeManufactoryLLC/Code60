import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ApplicationClient, LogRecord } from "../bridge/index.js";
import { parseLogQuery } from "../bridge/index.js";
import { copyText } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { DataTable, type RetainedTableQuery, type TableOptions } from "./data-table.js";
import { formatDateTime } from "./date-format.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { LogViewer } from "./log-model.js";
import { Modal } from "./modal.js";
import { ALL_PROJECTS, type PluginProject, projectLabel } from "./plugins/index.js";
import { RefreshAction } from "./refresh-action.js";
import { TablePager } from "./table-controls.js";

/** Run, launch and project ids stay hidden until shown in the table's settings. */
const DEFAULT_HIDDEN = ["runId", "appLaunchId", "projectId"];

const columns = [
  { key: "timestamp", title: "Time", width: 190, filter: "date" },
  { key: "severity", title: "Severity", width: 100, filter: "category" },
  { key: "component", title: "Component", width: 120, filter: "category" },
  { key: "event", title: "Event", width: 170, filter: "category" },
  { key: "runId", title: "Run", width: 180, filter: "text" },
  { key: "provider", title: "Provider", width: 110, filter: "category" },
  { key: "outcome", title: "Outcome", width: 110, filter: "category" },
  { key: "durationMs", title: "Duration (ms)", width: 120, filter: "number" },
  { key: "message", title: "Summary", width: 300, filter: "text" },
  { key: "appLaunchId", title: "App launch", width: 220, filter: "text" },
  { key: "projectId", title: "Project ID", width: 160, filter: "text" },
] satisfies {
  key: keyof LogRecord;
  title: string;
  width: number;
  filter: "text" | "date" | "number" | "category";
}[];
const display = (record: LogRecord, field: keyof LogRecord): string =>
  field === "timestamp" ? formatDateTime(record.timestamp) : String(record[field] ?? "");

export function LogsPage({
  api,
  active,
  projects,
  ...table
}: Pick<TableOptions, "lines" | "density" | "fit" | "textStyles"> & {
  api: ApplicationClient;
  active: boolean;
  /** Every known project; the filter shows one project's records by its stored ID. */
  projects: readonly PluginProject[];
}) {
  const [viewer] = useState(() => new LogViewer(api));
  const root = useRef<HTMLElement>(null);
  const state = useSyncExternalStore(viewer.subscribe, viewer.snapshot);
  const [filter, setFilter] = useState(ALL_PROJECTS);
  // A filter naming a project no longer known shows every project.
  const scopedProject = projects.some((entry) => entry.id === filter) ? filter : undefined;
  const scope = scopedProject ? "current" : "all";
  const [launchOnly, setLaunchOnly] = useState(false);
  const [appLaunchId, setAppLaunchId] = useState<string>();
  const [detailError, setDetailError] = useState("");
  const [filterError, setFilterError] = useState("");
  const [copied, setCopied] = useState("");
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState("");
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  useEffect(() => {
    if (!state.pending && state.page) setLastCheckedAt(Date.now());
  }, [state.pending, state.page]);
  useEffect(() => {
    if (state.page?.appLaunchId) setAppLaunchId(state.page.appLaunchId);
  }, [state.page?.appLaunchId]);
  useEffect(() => api.onLogsChanged(() => viewer.notice()), [api, viewer]);
  // The launch matters only while the filter is on: learning it from the first page must not
  // read the logs a second time.
  const launchFilter = launchOnly ? appLaunchId : undefined;
  useEffect(() => {
    viewer.activate(false);
    viewer.setContext(scopedProject ?? "all");
    viewer.configure({ scope, project: scopedProject, appLaunchId: launchFilter });
    // The project goes by its opaque instance ID, never its path; force a requery.
    viewer.notice();
    viewer.activate(active);
    return () => viewer.activate(false);
  }, [viewer, active, scope, scopedProject, launchFilter]);
  const queryChanged = useCallback(
    (query: RetainedTableQuery) => {
      try {
        viewer.configure(
          parseLogQuery({
            ...query,
            scope,
            project: scopedProject,
            appLaunchId: launchFilter,
          }),
        );
        setFilterError("");
      } catch {
        setFilterError(
          "This filter exceeds diagnostic query limits. Use at most 24 conditions and 200 characters per value.",
        );
      }
    },
    [viewer, scope, scopedProject, launchFilter],
  );
  const clear = async () => {
    setClearing(true);
    setClearError("");
    try {
      if (await api.clearLogs({ confirm: true })) {
        viewer.select(undefined);
        await viewer.refresh();
      }
    } catch {
      setClearError("Could not clear logs. Retry Clear logs.");
    } finally {
      setClearing(false);
    }
  };
  const select = async (id: string) => {
    setCopied("");
    setDetailError("");
    const record = state.page?.records.find((record) => record.id === id);
    viewer.select(record);
    try {
      const current = await api.logDetail({ id });
      if (viewer.snapshot().selected?.id !== id) return;
      if (!current)
        setDetailError(
          "This record expired or was cleared. The displayed snapshot is retained only until you close these details.",
        );
      else viewer.select(current);
    } catch {
      if (viewer.snapshot().selected?.id === id)
        setDetailError("Could not recheck this record. Showing the previously read snapshot.");
    }
  };
  async function navigate(operation: () => Promise<void>) {
    await operation();
    if (viewer.snapshot().error) return;
    requestAnimationFrame(() => {
      root.current?.querySelector(".carbon-table-scroll")?.scrollTo({ top: 0 });
      viewer.setFollowing(true);
    });
  }
  const page = state.page;
  return (
    <main
      ref={root}
      className="sessions logs-page"
      aria-label="Logs"
      onScrollCapture={(event) => {
        const target = event.target;
        if (target instanceof HTMLElement && target.classList.contains("carbon-table-scroll"))
          viewer.setFollowing(target.scrollTop === 0);
      }}
    >
      {page &&
      (page.status.unavailable ||
        page.status.dropped ||
        page.status.persistenceFailures ||
        page.status.malformed) ? (
        <p role="status">
          Some log entries are missing.
          {page.status.unavailable ? " Storage is unavailable." : ""}
          {page.status.lastFailureCode ? ` Last write error: ${page.status.lastFailureCode}.` : ""}
        </p>
      ) : null}
      {state.error && (
        <ErrorNotice
          message={state.error}
          action={{ label: "Retry", onClick: () => void viewer.retry() }}
        />
      )}
      {clearError && <ErrorNotice message={clearError} />}
      {filterError && <ErrorNotice message={filterError} />}
      {page?.state === "expired-cursor" && (
        <p role="status">
          This page expired after retention, clearing or an app restart.{" "}
          <AppButton type="button" onClick={() => void navigate(() => viewer.refresh())}>
            Show latest logs
          </AppButton>
        </p>
      )}
      <DataTable
        defaultHidden={DEFAULT_HIDDEN}
        {...table}
        tableId="logs"
        workspace="app-diagnostics"
        rows={page?.records ?? []}
        loading={state.pending || (!page && !state.error)}
        columns={columns}
        display={display}
        initialSort="timestamp"
        initialDescending
        selected={state.selected?.id}
        onSelect={(id) => void select(id)}
        onRetainedQuery={queryChanged}
        scope={
          <>
            {projects.length > 0 && (
              <CarbonSelect
                aria-label="Project"
                value={scopedProject ?? ALL_PROJECTS}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value={ALL_PROJECTS}>All projects</option>
                {projects.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {projectLabel(entry.path)}
                  </option>
                ))}
              </CarbonSelect>
            )}
            <div className="table-scope-check">
              <CarbonCheckbox
                labelText={<>Current launch only</>}
                checked={launchOnly}
                disabled={!page}
                onChange={(event) => setLaunchOnly(event.target.checked)}
              />
              <AppButton
                type="button"
                variant="quiet"
                className="small"
                aria-pressed={state.paused}
                onClick={() => viewer.pause(!state.paused)}
              >
                {state.paused ? "Resume viewing" : "Pause viewing"}
              </AppButton>
            </div>
          </>
        }
        pageActionBar={
          <RefreshAction
            lastCheckedAt={lastCheckedAt}
            disabled={state.pending}
            label={state.newRecords ? "Show latest" : "Refresh"}
            showLabel={state.newRecords}
            onRefresh={() => void navigate(() => viewer.refresh())}
          />
        }
        pageActions={[
          {
            id: "logs-2",
            label: "Clear logs",
            danger: true,
            run: () => void clear(),
            disabled: clearing,
          },
        ]}
      />
      {!state.pending && page?.state === "ready" && !page.records.length && (
        <p className="table-empty" role="status">
          No diagnostic logs match these filters.
        </p>
      )}
      <TablePager
        label="Log pages"
        page={state.pageNumber}
        summary={
          state.paused ? (
            <span role="status">Viewing paused. Diagnostic capture continues.</span>
          ) : state.pending ? (
            <span role="status">Loading…</span>
          ) : undefined
        }
        previous={{
          label: "Newer page",
          disabled: state.pending || !state.hasPrevious,
          onClick: () => void navigate(() => viewer.previous()),
        }}
        next={{
          label: "Older page",
          disabled: state.pending || !page?.cursor,
          onClick: () => void navigate(() => viewer.next()),
        }}
      />
      {state.selected && (
        <Modal
          passive
          title="Log record"
          busy={false}
          wide
          onClose={() => {
            viewer.select(undefined);
            setDetailError("");
          }}
        >
          {detailError && <p role="status">{detailError}</p>}
          <dl>
            {Object.entries(state.selected).map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>
                  <code>{String(value)}</code>
                </dd>
              </div>
            ))}
          </dl>
          <AppButton
            type="button"
            onClick={async () => {
              const source = JSON.stringify(state.selected, null, 2);
              try {
                await copyText(source);
                setCopied("Record copied.");
              } catch {
                setCopied("Copy failed. Retry Copy record.");
              }
            }}
          >
            <Icon name="copy" />
            Copy record
          </AppButton>
          {copied && <p role="status">{copied}</p>}
        </Modal>
      )}
    </main>
  );
}
