import { useEffect, useState } from "react";
import type { Factory, Snapshot } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, errorMessage, PageTitle } from "../../kit.js";
import {
  ProjectPicker,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import type { FactoryApi } from "./factory-api.js";
import { FACTORY_STEPS, factorySummary } from "./factory-model.js";

type Loaded = { state: "loading" } | { state: "failed"; error: string } | { state: "ready" };

/** What the page shows for one project: its Factory, the switch and a short guide. */
export function FactoryView({
  factory,
  busy,
  onToggle,
}: {
  factory: Factory;
  busy: boolean;
  onToggle(enable: boolean): void;
}) {
  const summary = factorySummary(factory);
  return (
    <section className="welcome" aria-label="Factory">
      <p>
        <strong>{summary.state}</strong>
      </p>
      <p>{summary.detail}</p>
      <AppButton
        variant={summary.enable ? "primary" : "secondary"}
        disabled={busy}
        onClick={() => onToggle(summary.enable)}
      >
        {summary.action}
      </AppButton>
      <h2>How a task moves</h2>
      <ol>
        {FACTORY_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p>The Factory does not build queued tasks yet. A queued task waits in Queued.</p>
    </section>
  );
}

/** Factory (KB-ARCH-019): turn a project's Factory on or off and see what it holds. */
export function FactoryPage({
  api,
  snapshot,
  onOpenProject,
}: {
  api: FactoryApi;
  snapshot: Snapshot;
  onOpenProject(): void;
}) {
  const [chosen, setChosen] = useState<string>();
  const [factory, setFactory] = useState<Factory>();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const projects = pluginProjects(snapshot.openProjects ?? [], snapshot.projects ?? []);
  const current = snapshot.projectInstanceId ? `open:${snapshot.projectInstanceId}` : undefined;
  const project = selectedPluginProject(projects, chosen ?? current);
  const identity = pluginProjectIdentity(project, snapshot.databaseEpoch);
  // A spec approval in any window changes what the Factory holds, so every page reads again.
  const revision = snapshot.pluginRevisions?.factory ?? 0;
  const key = identity && `${JSON.stringify(identity)}:${revision}`;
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
  return (
    <main className="specs-page" aria-label="Factory">
      <div className="specs-main">
        <header className="table-controls">
          <PageTitle
            page="factory"
            className="table-title"
            actionBarItems={
              project && (
                <div className="specs-selectors">
                  <ProjectPicker
                    projects={projects}
                    project={project}
                    inline={false}
                    onChoose={setChosen}
                  />
                  {projects.length === 1 && (
                    <p className="specs-path" title={project.path}>
                      {projectLabel(project.path)}
                    </p>
                  )}
                </div>
              )
            }
          />
        </header>
        {!project ? (
          <section className="welcome">
            <p>Open a project to set up its Factory. Recent projects appear here too.</p>
            <AppButton variant="primary" onClick={onOpenProject}>
              Open Project
            </AppButton>
          </section>
        ) : (
          <>
            {loaded.state === "failed" && <ErrorNotice message={loaded.error} />}
            {loaded.state === "loading" && <p className="empty">Reading the Factory…</p>}
            {factory && loaded.state !== "loading" && (
              <FactoryView factory={factory} busy={busy} onToggle={toggle} />
            )}
          </>
        )}
      </div>
    </main>
  );
}
