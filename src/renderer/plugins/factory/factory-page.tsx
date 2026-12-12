import { IconButton, Tag, Tile } from "@carbon/react";
import { useEffect, useState } from "react";
import type { AllFactories, Factory, FactorySettings, Snapshot } from "../../../bridge/index.js";
import { loadedProjects, recentProjects } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, errorMessage, Icon, PageTitle } from "../../kit.js";
import { pluginProjectIdentity, pluginProjects } from "../projects.js";
import type { FactoryApi } from "./factory-api.js";
import { FactoryHelp } from "./factory-help.js";
import { type FactoryCard, factoryCandidates, factoryCards } from "./factory-model.js";
import { type FactoryRead, FactorySettingsDialog } from "./factory-settings-dialog.js";
import { FactoryWizard } from "./factory-wizard.js";

/** One project's Factory: its icon and name, its state, and a gear that opens its settings. */
export function FactoryCardView({
  card,
  onSettings,
}: {
  card: FactoryCard;
  onSettings(card: FactoryCard): void;
}) {
  return (
    <li>
      <Tile className="factory-card">
        <div className="factory-card-settings">
          <IconButton
            kind="ghost"
            size="md"
            align="left"
            label={`${card.name} settings`}
            onClick={() => onSettings(card)}
          >
            <Icon name="settings" />
          </IconButton>
        </div>
        <Icon name="industry" className="factory-card-icon" width="64" height="64" />
        <h2 className="factory-card-name" title={card.path}>
          {card.name}
        </h2>
        <div className="factory-card-state">
          <Tag type={card.enabled ? "green" : "gray"} size="sm">
            {card.enabled ? "On" : "Off"}
          </Tag>
          {card.attention > 0 && (
            <Tag type="red" size="sm">
              {card.attention} Needs attention
            </Tag>
          )}
        </div>
      </Tile>
    </li>
  );
}

type Overview =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: AllFactories };

type Dialog =
  | { kind: "settings"; card: FactoryCard; read: FactoryRead; error?: string }
  | { kind: "new"; error?: string };

/**
 * Factory (KB-ARCH-019): a card for every project's Factory, each with a gear that opens its
 * settings, New Factory to set one up for another project, and Help last.
 */
export function FactoryPage({
  api,
  snapshot,
  onOpenProject,
}: {
  api: FactoryApi;
  /** The app snapshot, with the project this window shows. */
  snapshot: Snapshot & { projectId: string | null };
  onOpenProject(): void;
}) {
  const [overview, setOverview] = useState<Overview>({ state: "loading" });
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  // A change on this page raises it, so the cards read every Factory again.
  const [changes, setChanges] = useState(0);
  const projects = pluginProjects(recentProjects(snapshot), loadedProjects(snapshot));
  const epoch = snapshot.databaseEpoch;
  // A spec approval in any window changes what the Factory holds, so every page reads again.
  const revision = snapshot.pluginRevisions?.factory ?? 0;
  const tasksRevision = snapshot.pluginRevisions?.tasks ?? 0;
  // The page can mount while the plugin is off, so switching it on reads again.
  const on = snapshot.plugins?.factory === true;
  const listKey =
    epoch === undefined ? undefined : `${epoch}:${revision}:${tasksRevision}:${on}:${changes}`;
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
  const all = overview.state === "ready" ? overview.value : undefined;
  const cards = factoryCards(projects, all);
  const identity = (id: string) =>
    pluginProjectIdentity(
      projects.find((project) => project.id === id),
      epoch,
    );
  const fail = (prefix: string, cause: unknown) => `${prefix} ${errorMessage(cause, "Try again.")}`;
  const done = () => {
    setDialog(undefined);
    setChanges((count) => count + 1);
  };
  const openSettings = (card: FactoryCard) => {
    const target = identity(card.id);
    if (!target) return;
    setDialog({ kind: "settings", card, read: { state: "loading" } });
    // Only the dialog that asked takes the answer: another card may be open by then.
    const answer = (read: FactoryRead) =>
      setDialog((current) =>
        current?.kind === "settings" && current.card.id === card.id
          ? { ...current, read }
          : current,
      );
    api.get(target).then(
      (factory) => answer({ state: "ready", factory }),
      (cause: unknown) =>
        answer({ state: "failed", error: fail("Could not read the Factory.", cause) }),
    );
  };
  const save = (settings: FactorySettings, enabled: boolean) => {
    if (dialog?.kind !== "settings" || dialog.read.state !== "ready") return;
    const target = identity(dialog.card.id);
    if (!target) return;
    const read = dialog.read.factory;
    const keep = (factory: Factory) =>
      setDialog((current) =>
        current?.kind === "settings" ? { ...current, read: { state: "ready", factory } } : current,
      );
    const failed = (error: string) =>
      setDialog((current) => (current?.kind === "settings" ? { ...current, error } : current));
    setBusy(true);
    return api
      .saveSettings({ ...target, settings, revision: read.revision })
      .then(
        async (saved) => {
          if (saved.enabled === enabled) return done();
          // The settings stay in the database even if the switch fails, so a retry starts from them.
          keep(saved);
          try {
            await api.setEnabled({ ...target, enabled, revision: saved.revision });
            done();
          } catch (cause) {
            failed(fail(`Could not turn the Factory ${enabled ? "on" : "off"}.`, cause));
          }
        },
        (cause: unknown) => failed(fail("Could not save the settings.", cause)),
      )
      .finally(() => setBusy(false));
  };
  const create = (projectId: string, settings: FactorySettings) => {
    const target = identity(projectId);
    if (!target) return;
    setBusy(true);
    return api
      .get(target)
      .then((factory) => api.saveSettings({ ...target, settings, revision: factory.revision }))
      .then((saved) => api.setEnabled({ ...target, enabled: true, revision: saved.revision }))
      .then(done, (cause: unknown) =>
        setDialog((current) =>
          current?.kind === "new"
            ? { ...current, error: fail("Could not create the Factory.", cause) }
            : current,
        ),
      )
      .finally(() => setBusy(false));
  };
  if (projects.length === 0)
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
        <div className="factory-toolbar">
          <AppButton
            variant="primary"
            disabled={overview.state !== "ready"}
            onClick={() => setDialog({ kind: "new" })}
          >
            New Factory
          </AppButton>
        </div>
        {overview.state === "failed" && <ErrorNotice message={overview.error} />}
        {overview.state === "loading" && <p className="empty">Reading every project's Factory…</p>}
        {overview.state === "ready" && cards.length === 0 && (
          <p className="empty">No Factories yet.</p>
        )}
        {cards.length > 0 && (
          <ul className="factory-grid" aria-label="Factories">
            {cards.map((card) => (
              <FactoryCardView key={card.id} card={card} onSettings={openSettings} />
            ))}
          </ul>
        )}
        <FactoryHelp />
      </div>
      {dialog?.kind === "settings" && (
        <FactorySettingsDialog
          name={dialog.card.name}
          read={dialog.read}
          busy={busy}
          error={dialog.error}
          onSave={save}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.kind === "new" && (
        <FactoryWizard
          candidates={factoryCandidates(projects, all)}
          busy={busy}
          error={dialog.error}
          onCreate={create}
          onOpenProject={onOpenProject}
          onClose={() => setDialog(undefined)}
        />
      )}
    </main>
  );
}
