import {
  FACTORY_LINE_DEFAULTS,
  FACTORY_LINE_STAGES,
  type FactoryLine,
  type FactoryLineSettings,
  type FactoryLineStage,
  factoryLinePlace,
  factoryLineSettingsSchema,
} from "../../../bridge/index.js";
import { specStore } from "../specs/store.js";
import type { PluginStore } from "../store.js";
import { projectTaskStore } from "../tasks/store.js";
import { factoryStore } from "./store.js";

interface FactoryLineState {
  settings: FactoryLineSettings;
  /** 0 until a person first saves the gates. */
  revision: number;
  pulledAt: FactoryLine["pulledAt"];
}

/** The line's gates in the connected database. */
export interface FactoryLineStore {
  read(): FactoryLineState;
  /** Saves the gates when the stored revision is `revision`; throws when stale. */
  save(settings: FactoryLineSettings, revision: number, at: string): FactoryLineState;
  /** Records that a system gate pulled a spec into `stage` now; not a person's change. */
  pulled(stage: FactoryLineStage, at: string): void;
}

const parse = (text: unknown): Record<string, unknown> => {
  if (typeof text !== "string") return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/**
 * The gates a person saved, each stage read on its own: a stage whose saved gate cannot be read
 * falls back to its default, and so does a line nobody saved. Before anyone saved the gates,
 * Deploying's gate is the system's when any project's Factory had merging turned on, as each
 * project's own switch used to say (SEC-4.5.12).
 */
function readSettings(text: unknown, merged: () => boolean): FactoryLineSettings {
  const saved = parse(text);
  const defaults: FactoryLineSettings =
    (text === undefined || text === null) && merged()
      ? {
          ...FACTORY_LINE_DEFAULTS,
          "factory-deploying": { ...FACTORY_LINE_DEFAULTS["factory-deploying"], control: "system" },
        }
      : FACTORY_LINE_DEFAULTS;
  const settings = Object.fromEntries(
    FACTORY_LINE_STAGES.map((stage) => {
      const gate = factoryLineSettingsSchema.safeParse({ ...defaults, [stage]: saved[stage] });
      return [stage, gate.success ? gate.data[stage] : defaults[stage]];
    }),
  ) as FactoryLineSettings;
  return settings;
}

export function factoryLineStore(store: PluginStore): FactoryLineStore {
  const read = (): FactoryLineState => {
    const row = store.get(
      "SELECT settings, revision, pulled_at AS pulledAt FROM code60_factory_line WHERE id = 1",
    );
    const merged = () =>
      factoryStore(store)
        .saved()
        .some(({ project }) => factoryStore(store).state(project).settings.autoMerge);
    const times = parse(row?.pulledAt);
    return {
      settings: readSettings(row?.settings, merged),
      revision: row ? Number(row.revision) : 0,
      pulledAt: Object.fromEntries(
        FACTORY_LINE_STAGES.flatMap((stage) => {
          const at = times[stage];
          return typeof at === "string" && at.length <= 40 ? [[stage, at]] : [];
        }),
      ),
    };
  };
  return {
    read,
    save: (settings, revision, at) =>
      store.transaction(() => {
        const saved = read();
        if (saved.revision !== revision)
          throw new Error("The line's gates changed. Reload and try again.");
        store.run(
          "INSERT INTO code60_factory_line (id, settings, revision, pulled_at, updated_at) " +
            "VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET settings = excluded.settings, " +
            "revision = excluded.revision, updated_at = excluded.updated_at",
          JSON.stringify(settings),
          revision + 1,
          JSON.stringify(saved.pulledAt),
          at,
        );
        return read();
      }),
    pulled: (stage, at) =>
      store.transaction(() => {
        const saved = read();
        const pulledAt = JSON.stringify({ ...saved.pulledAt, [stage]: at });
        // A line nobody saved keeps its defaults: only the time is stored, at revision 0.
        store.run(
          "INSERT INTO code60_factory_line (id, settings, revision, pulled_at, updated_at) " +
            "VALUES (1, NULL, 0, ?, ?) ON CONFLICT (id) DO UPDATE SET pulled_at = excluded.pulled_at",
          pulledAt,
          at,
        );
      }),
  };
}

/** One spec on the line, as the backend places it. */
export interface LineSpec {
  project: string;
  taskId: string;
  specId: string;
  stage: FactoryLineStage;
  /** When its task last changed: the spec that waited longest goes first. */
  updatedAt: string;
}

/**
 * Every spec of `projects` on the line, each on its stage as the page places it: a draft on its
 * next step to write, a spec that needs attention where it stopped (SEC-2.3.10).
 */
export function lineSpecs(store: PluginStore, projects: readonly string[]): LineSpec[] {
  const tasks = projectTaskStore(store);
  const specs = specStore(store);
  const factory = factoryStore(store);
  return projects.flatMap((project) => {
    const steps = new Map(specs.list(project).map((spec) => [spec.id, spec.steps]));
    const items = new Map(factory.items(project).map((item) => [item.taskId, item]));
    return tasks.projectTasks(project).map((task) => ({
      project,
      taskId: task.id,
      specId: task.specId,
      stage: factoryLinePlace(steps.get(task.specId), task.status, items.get(task.id)).stage,
      updatedAt: task.updatedAt,
    }));
  });
}

/** How many specs each stage holds. */
export function lineCounts(specs: readonly LineSpec[]): FactoryLine["counts"] {
  const counts: Partial<Record<FactoryLineStage, number>> = {};
  for (const { stage } of specs) counts[stage] = (counts[stage] ?? 0) + 1;
  return counts;
}
