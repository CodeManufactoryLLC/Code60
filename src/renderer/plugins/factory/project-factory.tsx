import { useEffect, useState } from "react";
import type {
  Factory,
  FactoryLine,
  FactoryRepositorySettings,
  FactorySettings,
  PluginProjectRequest,
} from "../../../bridge/index.js";
import { FACTORY_CHECK_MS } from "../../../bridge/index.js";
import { errorMessage } from "../../kit.js";
import type { PluginProject } from "../projects.js";
import type { FactoryApi } from "./factory-api.js";
import { FactoryDetail } from "./factory-detail.js";
import type { FactoryRead } from "./factory-settings.js";
import { FactoryWizard } from "./factory-wizard.js";

const fail = (prefix: string, cause: unknown) => `${prefix} ${errorMessage(cause, "Try again.")}`;

/**
 * What a project's Settings tab shows: the project's Factory when one was saved, otherwise
 * New Factory for it.
 */
export async function projectFactoryView(
  api: Pick<FactoryApi, "listAll">,
  identity: PluginProjectRequest,
): Promise<"detail" | "new"> {
  const all = await api.listAll({ databaseEpoch: identity.databaseEpoch });
  return all.factories.some((factory) => factory.projectId === identity.projectId)
    ? "detail"
    : "new";
}

/**
 * One project's Factory, on its Settings tab: it reads the Factory again whenever `revision`
 * changes, counts down to its next pull, and saves its settings and switch.
 */
export function ProjectFactory({
  api,
  identity,
  open,
  revision,
}: {
  api: FactoryApi;
  identity: PluginProjectRequest;
  /** Whether the project is open: the Factory only works on an open project. */
  open: boolean;
  /** Changes whenever the Factory or a spec changes, in any window. */
  revision: string;
}) {
  // Why the last save failed, shown above the settings.
  const [error, setError] = useState<string>();
  const [factory, setFactory] = useState<FactoryRead>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  // Raised to read the Factory again when it had not checked its queues yet, so the countdown
  // to its next pull can start.
  const [recheck, setRecheck] = useState(0);
  const [line, setLine] = useState<FactoryLine>();
  const readKey = `${identity.projectId}:${identity.databaseEpoch}:${revision}:${recheck}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: readKey names every input of the read.
  useEffect(() => {
    let live = true;
    api.get(identity).then(
      (value) => live && setFactory({ state: "ready", factory: value }),
      (cause: unknown) =>
        live && setFactory({ state: "failed", error: fail("Could not read the Factory.", cause) }),
    );
    // The line's gates: Building's decides when this Factory next pulls. Unread, it counts none.
    api.line({ databaseEpoch: identity.databaseEpoch }).then(
      (read) => live && setLine(read),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [readKey]);
  // A Factory that is on but has not checked its queues since Code60 started has one within a
  // check's time: read it again then.
  const unchecked =
    factory.state === "ready" && factory.factory.enabled && !factory.factory.checkedAt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each read again waits for one more check.
  useEffect(() => {
    if (!unchecked) return;
    const timer = setTimeout(() => setRecheck((count) => count + 1), FACTORY_CHECK_MS);
    return () => clearTimeout(timer);
  }, [unchecked, recheck]);
  const save = (settings: FactorySettings, enabled: boolean) => {
    if (factory.state !== "ready") return;
    const read = factory.factory;
    setError(undefined);
    setBusy(true);
    return api
      .saveSettings({ ...identity, settings, revision: read.revision })
      .then(
        async (saved) => {
          // The settings stay in the database even if the switch fails, so a retry starts from them.
          setFactory({ state: "ready", factory: saved });
          if (saved.enabled !== enabled)
            try {
              setFactory({
                state: "ready",
                factory: await api.setEnabled({ ...identity, enabled, revision: saved.revision }),
              });
            } catch (cause) {
              setError(fail(`Could not turn the Factory ${enabled ? "on" : "off"}.`, cause));
            }
        },
        (cause: unknown) => setError(fail("Could not save the settings.", cause)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <FactoryDetail
      models={{ identity, modelOptions: api.modelOptions }}
      open={open}
      factory={factory}
      busy={busy}
      error={error}
      onSave={save}
      gates={line}
      building={line?.counts["factory-building"] ?? 0}
    />
  );
}

/**
 * New Factory for a project with none: saves the settings, turns the Factory on, then calls
 * `onCreated`.
 */
export function ProjectFactoryWizard({
  api,
  identity,
  project,
  onCreated,
  onClose,
}: {
  api: FactoryApi;
  identity: PluginProjectRequest;
  project: PluginProject;
  onCreated(): void;
  onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [providers, setProviders] = useState<Factory["providers"]>();
  const [suggested, setSuggested] = useState<FactoryRepositorySettings>();
  const { databaseEpoch, projectId } = identity;
  useEffect(() => {
    let active = true;
    api.get({ databaseEpoch, projectId }).then(
      (factory) => {
        if (!active) return;
        setProviders(factory.providers);
        // Nobody saved this Factory yet: its settings hold what GitHub reports for the repository.
        if (factory.revision === 0) setSuggested(factory.settings);
      },
      (cause: unknown) => {
        if (active) setError(fail("Could not read providers.", cause));
      },
    );
    return () => {
      active = false;
    };
  }, [api, databaseEpoch, projectId]);
  const create = (settings: FactorySettings) => {
    setBusy(true);
    setError(undefined);
    return api
      .get(identity)
      .then((factory) => api.saveSettings({ ...identity, settings, revision: factory.revision }))
      .then((saved) => api.setEnabled({ ...identity, enabled: true, revision: saved.revision }))
      .then(onCreated, (cause: unknown) => setError(fail("Could not create the Factory.", cause)))
      .finally(() => setBusy(false));
  };
  return (
    <FactoryWizard
      providers={providers}
      suggested={suggested}
      models={{ identity, modelOptions: api.modelOptions }}
      project={project}
      busy={busy}
      error={error}
      onCreate={create}
      onClose={() => {
        if (!busy) onClose();
      }}
    />
  );
}
