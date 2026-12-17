import {
  FACTORY_GATE_ASKS,
  FACTORY_LINE_DEFAULTS,
  FACTORY_LINE_STAGES,
  type FactoryGateAsk,
  type FactoryLine,
  type FactoryLineSettings,
  type FactoryLineStage,
  factoryGateAskSchema,
  factoryLinePlace,
  factoryLineSettingsSchema,
} from "../../../bridge/index.js";
import { specStore } from "../specs/store.js";
import type { PluginStore } from "../store.js";
import { projectTaskStore } from "../tasks/store.js";
import { factoryStore } from "./store.js";

/** A spec a system gate had Relay write a step of, with the project that holds it. */
export interface LineAsk extends FactoryGateAsk {
  project: string;
}

interface FactoryLineState {
  settings: FactoryLineSettings;
  /** 0 until a person first saves the gates. */
  revision: number;
  pulledAt: FactoryLine["pulledAt"];
  /** The specs a system gate had Relay write a step of, the most recent last. */
  asked: LineAsk[];
}

/** The line's gates in the connected database. */
export interface FactoryLineStore {
  read(): FactoryLineState;
  /** Saves the gates when the stored revision is `revision`; throws when stale. */
  save(settings: FactoryLineSettings, revision: number, at: string): FactoryLineState;
  /** Records that a system gate pulled a spec into `stage` now; not a person's change. */
  pulled(stage: FactoryLineStage, at: string): void;
  /**
   * Records that a system gate had Relay write a step of `ask`'s spec, in place of any earlier
   * record of that spec. Records `keep` refuses, and the oldest past `FACTORY_GATE_ASKS`, go.
   */
  asked(ask: LineAsk, keep: (earlier: LineAsk) => boolean): void;
}

/** The saved records of gate requests that can still be read; any other entry is left out. */
function readAsked(text: unknown): LineAsk[] {
  if (typeof text !== "string") return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { project, ...rest } = entry as Record<string, unknown>;
    const ask = factoryGateAskSchema.safeParse(rest);
    return typeof project === "string" && ask.success ? [{ ...ask.data, project }] : [];
  });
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
      "SELECT settings, revision, pulled_at AS pulledAt, asked FROM code60_factory_line WHERE id = 1",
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
      asked: readAsked(row?.asked),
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
    asked: (ask, keep) =>
      store.transaction(() => {
        const asked = [
          ...read().asked.filter((earlier) => earlier.specId !== ask.specId && keep(earlier)),
          ask,
        ].slice(-FACTORY_GATE_ASKS);
        // As with `pulled`, a line nobody saved keeps its defaults at revision 0.
        store.run(
          "INSERT INTO code60_factory_line (id, settings, revision, asked, updated_at) " +
            "VALUES (1, NULL, 0, ?, ?) ON CONFLICT (id) DO UPDATE SET asked = excluded.asked",
          JSON.stringify(asked),
          ask.at,
        );
      }),
  };
}

/**
 * The records whose spec is still at the revision it was asked at: the specs a gate holds until
 * they change. A spec that is gone, or cannot be read, is not held.
 */
export function heldAsks(store: PluginStore, asked: readonly LineAsk[]): LineAsk[] {
  const specs = specStore(store);
  return asked.filter((ask) => {
    try {
      return specs.get(ask.project, ask.specId).revision === ask.revision;
    } catch {
      return false;
    }
  });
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
