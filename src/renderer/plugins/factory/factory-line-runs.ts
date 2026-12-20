import { useEffect, useRef, useState } from "react";
import type { WorkflowRecord, WorkflowSpec } from "../../../bridge/index.js";
import { isWorkflowInProgress } from "../../kit.js";
import type { TrajectoryStage } from "../spec-trajectory.js";
import type { FactoryApi } from "./factory-api.js";
import type { LineGroup } from "./factory-line.js";

/** How the line reads the workflows building its specs. */
export interface LineRuns {
  /** Every workflow, as Mission Control's Workflows list reads them. */
  list(): Promise<readonly WorkflowRecord[]>;
  /** The spec a workflow builds; null when it builds none. */
  specOf(workflowId: string): Promise<WorkflowSpec>;
}

/** The stage whose specs show their workflow's progress: a Factory build or a run by hand. */
const RUN_STAGES: ReadonlySet<TrajectoryStage> = new Set(["factory-building"]);

/**
 * The stage whose specs may wait on a question their review, repair or merge workflow asked: each
 * shows who holds it now (REQ-4.7), so its workflow is read too.
 */
const ASKING_STAGES: ReadonlySet<TrajectoryStage> = new Set(["factory-review"]);

/** How often the line reads the workflows again while a spec is building or running. */
const LINE_RUNS_REFRESH_MS = 5_000;

const createdMs = (record: WorkflowRecord) => Date.parse(record.createdAt) || 0;

/**
 * Each spec's latest workflow, by spec ID. A Factory build names its spec; any other workflow is
 * matched through `specs`, the specs already looked up by workflow ID.
 */
export function runsBySpec(
  records: readonly WorkflowRecord[],
  specs: ReadonlyMap<string, WorkflowSpec>,
): Map<string, WorkflowRecord> {
  const runs = new Map<string, WorkflowRecord>();
  for (const record of records) {
    const specId =
      record.origin?.kind === "factory" ? record.origin.specId : specs.get(record.id)?.specId;
    if (!specId) continue;
    const known = runs.get(specId);
    if (!known || createdMs(record) > createdMs(known)) runs.set(specId, record);
  }
  return runs;
}

/**
 * The line's groups with each building or running spec's workflow attached to its row. Within a
 * stage, the specs that need attention come first, so a stack never hides one.
 */
export function withRuns(
  groups: readonly LineGroup[],
  runs: ReadonlyMap<string, WorkflowRecord>,
): LineGroup[] {
  return groups.map((group) => {
    if (ASKING_STAGES.has(group.stage))
      return {
        ...group,
        rows: group.rows.map((row) => {
          const asking = runs.get(row.specId);
          return asking ? { ...row, asking } : row;
        }),
      };
    if (!RUN_STAGES.has(group.stage)) return group;
    const rows = group.rows.map((row) => {
      const run = runs.get(row.specId);
      return run ? { ...row, run } : row;
    });
    const stalled = rows.filter((row) => row.stalled);
    return {
      ...group,
      rows: stalled.length ? [...stalled, ...rows.filter((row) => !row.stalled)] : rows,
    };
  });
}

/** Whether any spec on the line is building, running or in review, so its workflow is worth reading. */
export const lineHasRuns = (groups: readonly LineGroup[] | undefined): boolean =>
  groups?.some(
    (group) =>
      (RUN_STAGES.has(group.stage) || ASKING_STAGES.has(group.stage)) && group.rows.length > 0,
  ) ?? false;

/**
 * The workflows of the line's building and running specs, read now and every
 * `LINE_RUNS_REFRESH_MS` while `wanted`, for the database `epoch`. A run started by hand names no
 * spec, so each one still in progress is looked up once. A failed read keeps the last progress.
 */
export function useLineRuns(
  runs: LineRuns | undefined,
  wanted: boolean,
  epoch: number | undefined,
): ReadonlyMap<string, WorkflowRecord> {
  const [found, setFound] = useState<ReadonlyMap<string, WorkflowRecord>>(new Map());
  const specs = useRef(new Map<string, WorkflowSpec>());
  // The app makes `runs` anew on each render; the reads follow the latest without restarting.
  const latest = useRef(runs);
  latest.current = runs;
  const available = runs !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch starts the reads over for a new database.
  useEffect(() => {
    specs.current = new Map();
    if (!available || !wanted) return;
    let live = true;
    const read = async () => {
      const source = latest.current;
      if (!source) return;
      try {
        const records = await source.list();
        const unknown = records.filter(
          (record) =>
            !record.origin && isWorkflowInProgress(record) && !specs.current.has(record.id),
        );
        await Promise.all(
          unknown.map((record) =>
            source.specOf(record.id).then(
              (spec) => specs.current.set(record.id, spec),
              () => undefined,
            ),
          ),
        );
        if (live) setFound(runsBySpec(records, specs.current));
      } catch {
        // The next read tries again.
      }
    };
    void read();
    const timer = setInterval(() => void read(), LINE_RUNS_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [available, wanted, epoch]);
  return found;
}

const AGENT_REFRESH_MS = 2_000;

/** One read for the whole line. Do not show a stale count if the connection drops. */
export function useWorkingAgents(
  api: Pick<FactoryApi, "workingAgents">,
  epoch: number | undefined,
): ReadonlyMap<string, number> | undefined {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>();
  useEffect(() => {
    setCounts(undefined);
    if (epoch === undefined || !api.workingAgents) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const rows = await api.workingAgents({ databaseEpoch: epoch });
        if (!live) return;
        setCounts((shown) =>
          shown?.size === rows.length &&
          rows.every(({ specId, count }) => shown.get(specId) === count)
            ? shown
            : new Map(rows.map(({ specId, count }) => [specId, count])),
        );
      } catch {
        if (live) setCounts(undefined);
      }
      if (live) timer = setTimeout(read, AGENT_REFRESH_MS);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, epoch]);
  return counts;
}
