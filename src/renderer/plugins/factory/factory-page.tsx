import { Checkbox } from "@carbon/react";
import { useEffect, useState } from "react";
import type { AllFactories, Factory, FactorySettings, Snapshot } from "../../../bridge/index.js";
import { loadedProjects, recentProjects } from "../../../bridge/index.js";
import type { RowDensity, TableLines, TextStyles } from "../../kit.js";
import {
  Button as AppButton,
  DataTable,
  ErrorNotice,
  errorMessage,
  PageTitle,
  TextInput,
} from "../../kit.js";
import {
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
  storedProjectId,
} from "../projects.js";
import type { FactoryApi } from "./factory-api.js";
import {
  draftSettings,
  FACTORY_STEPS,
  factoryCell,
  factoryNotes,
  factoryRows,
  factorySummary,
  factoryTableColumns,
  type SettingsDraft,
  settingsDraft,
} from "./factory-model.js";

type Loaded = { state: "loading" } | { state: "failed"; error: string } | { state: "ready" };

const FIELDS: readonly {
  key: Exclude<keyof SettingsDraft, "autoApprove" | "autoMerge" | "requireChecks">;
  label: string;
  help: string;
}[] = [
  {
    key: "baseBranch",
    label: "Base branch",
    help: "The local branch each build starts from.",
  },
  {
    key: "checkCommand",
    label: "Check command",
    help: "A command every task must pass, such as npm run check. Leave empty for none.",
  },
  {
    key: "everyMinutes",
    label: "Minutes between builds",
    help: "The Factory starts the next queued task this long after it started the last one.",
  },
  {
    key: "maxMinutes",
    label: "Minutes for one build",
    help: "A build that takes longer is stopped and its task moves to Needs attention.",
  },
  {
    key: "maxAttempts",
    label: "Builds for one task",
    help: "After this many builds of one approved spec, the task moves to Needs attention.",
  },
  {
    key: "maxReviews",
    label: "Reviews for one task",
    help: "If the reviewer still asks for changes at this review, the task moves to Needs attention.",
  },
  {
    key: "reviewNotes",
    label: "Notes for the reviewer",
    help: "Extra rules for the reviewer of every pull request, such as what a change must never touch. Leave empty for none.",
  },
  {
    key: "mergeMethod",
    label: "Merge method",
    help: "squash, merge or rebase. A merge queue uses its own method.",
  },
  {
    key: "protectedPaths",
    label: "Protected paths",
    help: "Paths only a person may merge a change to, separated by commas, such as db/migrations or *.lock. Always protected: .github, CODEOWNERS, SECURITY.md and CONSTITUTION.md.",
  },
];

/** The settings form. It keeps its own draft, so a Factory step does not undo what is typed. */
export function FactorySettingsForm({
  settings,
  busy,
  onSave,
}: {
  settings: FactorySettings;
  busy: boolean;
  onSave(settings: FactorySettings): void;
}) {
  const [draft, setDraft] = useState(() => settingsDraft(settings));
  const [problem, setProblem] = useState<string>();
  const save = () => {
    const next = draftSettings(draft);
    if (typeof next === "string") return setProblem(next);
    setProblem(undefined);
    onSave(next);
  };
  return (
    <form
      className="specs-changes"
      aria-label="Factory settings"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <h2>What the Factory may do</h2>
      {FIELDS.map(({ key, label, help }) => (
        <TextInput
          key={key}
          labelText={label}
          helperText={help}
          value={draft[key]}
          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        />
      ))}
      <Checkbox
        id="factory-auto-approve"
        labelText="Let build agents edit files and run commands without asking"
        checked={draft.autoApprove}
        onChange={(_event, { checked }) => setDraft({ ...draft, autoApprove: checked })}
      />
      <p className="specs-note">
        No one answers a Factory build. With this off, every permission an agent asks for is denied,
        and most builds will fail. With it on, agents work without asking in the build's own
        worktree.
      </p>
      <Checkbox
        id="factory-auto-merge"
        labelText="Merge an approved pull request without asking"
        checked={draft.autoMerge}
        onChange={(_event, { checked }) => setDraft({ ...draft, autoMerge: checked })}
      />
      <Checkbox
        id="factory-require-checks"
        labelText="Merge only when at least one check ran on the approved commit"
        checked={draft.requireChecks}
        onChange={(_event, { checked }) => setDraft({ ...draft, requireChecks: checked })}
      />
      <p className="specs-note">
        With merging off, an approved pull request waits for you. With it on, the Factory merges
        when the pull request is still at the commit its reviewer approved, every check on that
        commit passed and no protected path changed. It never bypasses branch protection.
      </p>
      {problem && <ErrorNotice message={problem} />}
      <div>
        <AppButton variant="secondary" type="submit" disabled={busy}>
          Save settings
        </AppButton>
      </div>
    </form>
  );
}

/** What the page shows for one project: its Factory, the switch, settings and a short guide. */
export function FactoryView({
  factory,
  busy,
  onToggle,
  onSave,
}: {
  factory: Factory;
  busy: boolean;
  onToggle(enable: boolean): void;
  onSave(settings: FactorySettings): void;
}) {
  const summary = factorySummary(factory);
  const notes = factoryNotes(factory);
  return (
    // Not the welcome screen's section: that one drags the window, and a form must not.
    <section className="specs-changes" aria-label="Factory">
      <p>
        <strong>{summary.state}</strong>
      </p>
      <p>{summary.detail}</p>
      <div>
        <AppButton
          variant={summary.enable ? "primary" : "secondary"}
          disabled={busy}
          onClick={() => onToggle(summary.enable)}
        >
          {summary.action}
        </AppButton>
      </div>
      {notes.length > 0 && (
        <>
          <h2>What the Factory last did</h2>
          <ul>
            {notes.map((entry) => (
              <li key={entry.taskId}>
                <strong>{entry.name}</strong>: {entry.note}
              </li>
            ))}
          </ul>
        </>
      )}
      <FactorySettingsForm
        key={factory.revision}
        settings={factory.settings}
        busy={busy}
        onSave={onSave}
      />
      <h2>How a task moves</h2>
      <ol>
        {FACTORY_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p>
        The Factory works only while this project is open and Code60 is running. Each task is built
        on the branch <code>code60/factory-</code> followed by the task's id. When a task reaches
        Done, the Factory removes its worktrees and local branches from this computer. It never
        deletes a branch on GitHub: turn on "Automatically delete head branches" in the repository's
        settings for that.
      </p>
    </section>
  );
}

type Overview =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: AllFactories };

/**
 * Factory (KB-ARCH-019): every project's Factory in one table, and the chosen project's switch
 * and settings below it.
 */
export function FactoryPage({
  api,
  snapshot,
  onOpenProject,
  lines,
  density,
  fit,
  textStyles,
}: {
  api: FactoryApi;
  /** The app snapshot, with the project this window shows. */
  snapshot: Snapshot & { projectId: string | null };
  onOpenProject(): void;
  lines: TableLines;
  density: RowDensity;
  fit: boolean;
  textStyles: TextStyles;
}) {
  const [chosen, setChosen] = useState<string>();
  // The Factory that was read, with the project it belongs to: another project never shows it.
  const [held, setHeld] = useState<{ path: string; factory: Factory }>();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [overview, setOverview] = useState<Overview>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const current = storedProjectId(loadedProjects(snapshot), snapshot.projectId);
  const project = selectedPluginProject(projects, chosen ?? current);
  const identity = pluginProjectIdentity(project, snapshot.databaseEpoch);
  const path = project?.path;
  const factory = held && held.path === path ? held.factory : undefined;
  const setFactory = (value: Factory) => path && setHeld({ path, factory: value });
  // A spec approval in any window changes what the Factory holds, so every page reads again.
  const revision = snapshot.pluginRevisions?.factory ?? 0;
  // The page can be mounted while the plugin is off, so switching it on reads again.
  const on = snapshot.plugins?.factory === true;
  const key = identity && `${JSON.stringify(identity)}:${revision}:${on}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of the read.
  useEffect(() => {
    if (!identity) return;
    let live = true;
    api.get(identity).then(
      (value) => {
        if (!live) return;
        setFactory(value);
        setLoaded({ state: "ready" });
      },
      (cause: unknown) => {
        if (live)
          setLoaded({
            state: "failed",
            error: `Could not read the Factory. ${errorMessage(cause, "Try again.")}`,
          });
      },
    );
    return () => {
      live = false;
    };
  }, [key]);
  // The table counts tasks in the Factory columns, so a task moved on any board reads it again.
  const epoch = snapshot.databaseEpoch;
  const tasksRevision = snapshot.pluginRevisions?.tasks ?? 0;
  const listKey = epoch === undefined ? undefined : `${epoch}:${revision}:${tasksRevision}:${on}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: listKey names every input of the read.
  useEffect(() => {
    if (epoch === undefined) return;
    let live = true;
    api.listAll({ databaseEpoch: epoch }).then(
      (value) => live && setOverview({ state: "ready", value }),
      (cause: unknown) =>
        live &&
        setOverview({
          state: "failed",
          error: `Could not read every project's Factory. ${errorMessage(cause, "Try again.")}`,
        }),
    );
    return () => {
      live = false;
    };
  }, [listKey]);
  const rows = overview.state === "ready" ? factoryRows(projects, overview.value) : [];
  const toggle = (enabled: boolean) => {
    if (!identity || !factory) return;
    setBusy(true);
    api
      .setEnabled({ ...identity, enabled, revision: factory.revision })
      .then(
        (value) => {
          setFactory(value);
          setLoaded({ state: "ready" });
        },
        (cause: unknown) =>
          setLoaded({
            state: "failed",
            error: `Could not turn the Factory ${enabled ? "on" : "off"}. ${errorMessage(cause, "Try again.")}`,
          }),
      )
      .finally(() => setBusy(false));
  };
  const save = (settings: FactorySettings) => {
    if (!identity || !factory) return;
    setBusy(true);
    api
      .saveSettings({ ...identity, settings, revision: factory.revision })
      .then(
        (value) => {
          setFactory(value);
          setLoaded({ state: "ready" });
        },
        (cause: unknown) =>
          setLoaded({
            state: "failed",
            error: `Could not save the settings. ${errorMessage(cause, "Try again.")}`,
          }),
      )
      .finally(() => setBusy(false));
  };
  if (!project)
    return (
      <main className="specs-page specs-page--scroll factory-page" aria-label="Factory">
        <div className="specs-main">
          <header className="table-controls">
            <PageTitle page="factory" className="table-title" />
          </header>
          <section className="welcome">
            <p>Open a project to set up its Factory.</p>
            <AppButton variant="primary" onClick={onOpenProject}>
              Open Project
            </AppButton>
          </section>
        </div>
      </main>
    );
  return (
    <main className="specs-page specs-page--scroll factory-page" aria-label="Factory">
      <div className="specs-main">
        {overview.state === "failed" && <ErrorNotice message={overview.error} />}
        <DataTable
          tableId="factory"
          rows={rows}
          columns={factoryTableColumns}
          display={factoryCell}
          initialSort="project"
          emptyMessage={
            overview.state === "loading" ? "Reading every project's Factory…" : "No projects yet."
          }
          lines={lines}
          density={density}
          fit={fit}
          textStyles={textStyles}
          selected={project.id}
          onSelect={setChosen}
        />
        <h2 className="factory-project" title={project.path}>
          {projectLabel(project.path)}
        </h2>
        {loaded.state === "failed" && <ErrorNotice message={loaded.error} />}
        {(loaded.state === "loading" || (!factory && loaded.state === "ready")) && (
          <p className="empty">Reading the Factory…</p>
        )}
        {factory && loaded.state !== "loading" && (
          <FactoryView factory={factory} busy={busy} onToggle={toggle} onSave={save} />
        )}
      </div>
    </main>
  );
}
