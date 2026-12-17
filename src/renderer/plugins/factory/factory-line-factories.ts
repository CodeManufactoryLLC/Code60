import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AllProjectTasks,
  AllSpecs,
  AllSpecsRequest,
  Factory,
  ProjectSpecSummary,
  ProjectTaskStatus,
  SpecSteps,
} from "../../../bridge/index.js";
import type { FactoryApi } from "./factory-api.js";

/**
 * The task statuses whose project's Factory the line reads: Queued, Building, In review,
 * Deploying, Needs attention and Done.
 */
const LINE_FACTORY_STATUSES: ReadonlySet<ProjectTaskStatus> = new Set<ProjectTaskStatus>([
  "factory-queued",
  "factory-building",
  "factory-review",
  "factory-deploying",
  "factory-attention",
  "done",
]);

/** The task statuses whose work runs, so the line reads the Factories again while one has a spec. */
const LINE_WORK_STATUSES: ReadonlySet<ProjectTaskStatus> = new Set<ProjectTaskStatus>([
  "factory-building",
  "factory-review",
  "factory-deploying",
]);

/** How often the line reads the Factories again while a spec builds, is reviewed or deploys. */
export const LINE_FACTORIES_REFRESH_MS = 5_000;

/** Every project with a spec in a Factory stage, sorted, so the list is a stable read key. */
export function lineFactoryProjects(all: AllProjectTasks | undefined): string[] {
  if (!all) return [];
  const ids = all.boards
    .filter((board) => board.tasks.some((task) => LINE_FACTORY_STATUSES.has(task.status)))
    .map((board) => board.projectId);
  return [...new Set(ids)].sort();
}

/**
 * Whether any spec builds, is reviewed or deploys. Read from the tasks' statuses rather than the
 * line's groups, which are built from the Factories this read returns.
 */
export const lineHasWork = (all: AllProjectTasks | undefined): boolean =>
  all?.boards.some((board) => board.tasks.some((task) => LINE_WORK_STATUSES.has(task.status))) ??
  false;

/**
 * The read Factories with this read's answers merged in: a Factory read again replaces the shown
 * one, a failed read keeps it, and a project no longer in `projects` is dropped.
 */
export function mergeFactories(
  shown: ReadonlyMap<string, Factory>,
  projects: readonly string[],
  read: ReadonlyMap<string, Factory>,
): ReadonlyMap<string, Factory> {
  const next = new Map<string, Factory>();
  for (const projectId of projects) {
    const factory = read.get(projectId) ?? shown.get(projectId);
    if (factory) next.set(projectId, factory);
  }
  return next;
}

/** The line's Factories and a way to show one a person's action returned. */
export interface LineFactories {
  factories: ReadonlyMap<string, Factory>;
  /** Shows `factory` for its project at once, as Pull now does. */
  show(projectId: string, factory: Factory): void;
}

/**
 * The Factory of every project with a spec in a Factory stage, by project ID, read when that list
 * or `listKey` changes and every `LINE_FACTORIES_REFRESH_MS` while a spec builds, is reviewed or
 * deploys. A failed read keeps the Factory last read for that project.
 */
export function useLineFactories(
  api: Pick<FactoryApi, "get">,
  all: AllProjectTasks | undefined,
  epoch: number | undefined,
  listKey: string | undefined,
): LineFactories {
  const [factories, setFactories] = useState<ReadonlyMap<string, Factory>>(new Map());
  const projects = lineFactoryProjects(all);
  const wanted = lineHasWork(all);
  const key = `${listKey}:${projects.join(",")}`;
  // The app makes `api` anew on each render; the reads follow the latest without restarting.
  const latest = useRef(api);
  latest.current = api;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of the read.
  useEffect(() => {
    if (epoch === undefined || projects.length === 0) return setFactories(new Map());
    let live = true;
    const read = async () => {
      const answers = await Promise.all(
        projects.map((projectId) =>
          latest.current.get({ databaseEpoch: epoch, projectId }).then(
            (factory) => [projectId, factory] as const,
            () => undefined,
          ),
        ),
      );
      const found = new Map(answers.filter((entry) => entry !== undefined));
      if (live) setFactories((shown) => mergeFactories(shown, projects, found));
    };
    void read();
    const timer = wanted ? setInterval(() => void read(), LINE_FACTORIES_REFRESH_MS) : undefined;
    return () => {
      live = false;
      if (timer) clearInterval(timer);
    };
  }, [key, epoch, wanted]);
  const show = (projectId: string, factory: Factory) =>
    setFactories((shown) => new Map(shown).set(projectId, factory));
  return { factories, show };
}

/** The specs the line reads: each spec's summary, and its four step states, by spec ID. */
export interface LineSpecSteps {
  /** Undefined until the first read answers; empty when the list cannot be read. */
  summaries: ReadonlyMap<string, ProjectSpecSummary> | undefined;
  steps: ReadonlyMap<string, SpecSteps>;
}

const NO_STEPS: ReadonlyMap<string, SpecSteps> = new Map();

/** Each spec's four step states, by spec ID. */
export const specStepsOf = (
  summaries: ReadonlyMap<string, ProjectSpecSummary> | undefined,
): ReadonlyMap<string, SpecSteps> =>
  summaries ? new Map([...summaries].map(([id, spec]) => [id, spec.steps])) : NO_STEPS;

/**
 * Every spec, read through `listAll` (the Specs plugin's list of every project's specs) once the
 * line loads and again when `key` changes. A failed read keeps the specs last read, or none.
 */
export function useLineSpecSteps(
  listAll: ((request: AllSpecsRequest) => Promise<AllSpecs>) | undefined,
  epoch: number | undefined,
  key: string | undefined,
): LineSpecSteps {
  const [summaries, setSummaries] = useState<ReadonlyMap<string, ProjectSpecSummary>>();
  const latest = useRef(listAll);
  latest.current = listAll;
  const available = listAll !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of the read.
  useEffect(() => {
    if (epoch === undefined || !available) return setSummaries(new Map());
    const read = latest.current;
    if (!read) return;
    let live = true;
    read({ databaseEpoch: epoch }).then(
      (answer) => live && setSummaries(new Map(answer.specs.map((spec) => [spec.id, spec]))),
      () => live && setSummaries((shown) => shown ?? new Map()),
    );
    return () => {
      live = false;
    };
  }, [key, available]);
  const steps = useMemo(() => specStepsOf(summaries), [summaries]);
  return { summaries, steps };
}
