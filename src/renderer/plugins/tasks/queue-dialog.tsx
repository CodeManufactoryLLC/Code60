import { ContentSwitcher, SelectItem, Switch } from "@carbon/react";
import { useEffect, useId, useState } from "react";
import type {
  Factory,
  FactorySettings,
  PluginProjectRequest,
  QueueFactoryTask,
} from "../../../bridge/index.js";
import { Button as AppButton, Select as CarbonSelect, ErrorNotice, Modal } from "../../kit.js";
import { type ModelSource, type ReadModels, useBuildModels } from "../build-models.js";

export type QueueBuild = Pick<QueueFactoryTask, "provider" | "modelSettings" | "verifier">;
export type { ReadModels } from "../build-models.js";

/** A connected provider a spec can be queued with. */
export interface QueueProvider {
  id: string;
  name: string;
}

/** One choice of the provider a spec is built with; empty for the Factory's own. */
export interface QueueChoice {
  value: string;
  label: string;
}

/** Add to Factory queue asks which provider builds the spec even with one provider, which may offer many models. */
export const queueAsks = (providers: readonly QueueProvider[] | undefined): boolean =>
  (providers?.length ?? 0) > 0;

/** Each role starts on its Factory default, followed by the connected providers. */
export const queueChoices = (providers: readonly QueueProvider[]): QueueChoice[] => [
  { value: "", label: "Factory default" },
  ...providers.map(({ id, name }) => ({ value: id, label: name })),
];

/** Keep the two selections and their live model queries independent across tab changes. */
function useQueueModel(
  {
    identity,
    modelOptions,
    providers,
    busy,
  }: ModelSource & {
    providers: readonly QueueProvider[];
    busy: boolean;
  },
  enabled = true,
) {
  const [selection, setSelection] = useState<QueueBuild["verifier"]>();
  const choice = enabled ? selection : undefined;
  const provider = choice?.provider ?? "";
  const connected = !provider || providers.some((entry) => entry.id === provider);
  const models = useBuildModels({
    identity,
    modelOptions,
    provider,
    connected,
    chosen: choice?.modelSettings ?? [],
    onChange: (modelSettings) => {
      setSelection({ provider, ...(modelSettings.length ? { modelSettings } : {}) });
    },
    busy,
  });
  return {
    choice,
    connected,
    ...models,
    select: (provider: string) => setSelection(provider ? { provider } : undefined),
  };
}

export function FactoryQueueDialog({
  name,
  identity,
  modelOptions,
  readFactory,
  settings,
  approve = false,
  providers,
  busy,
  error,
  onClose,
  onQueue,
}: {
  /** The spec's name. */
  name: string;
  identity: PluginProjectRequest;
  modelOptions?: ReadModels | undefined;
  readFactory?: ((request: PluginProjectRequest) => Promise<Factory>) | undefined;
  settings?: FactorySettings | undefined;
  approve?: boolean;
  providers: readonly QueueProvider[];
  busy: boolean;
  /** Why the last try failed, if it did. */
  error: string;
  onClose(): void;
  onQueue(build: QueueBuild): void;
}) {
  const id = useId();
  const [tab, setTab] = useState<"build" | "verify">("build");
  const { projectId, databaseEpoch } = identity;
  const [loaded, setLoaded] = useState<FactorySettings | null>();

  useEffect(() => {
    if (!readFactory || loaded !== undefined) return;
    let active = true;
    readFactory({ projectId, databaseEpoch }).then(
      (factory) => {
        if (active) setLoaded(factory.settings);
      },
      () => {
        if (active) setLoaded(null);
      },
    );
    return () => {
      active = false;
    };
  }, [readFactory, projectId, databaseEpoch, loaded]);
  const defaults = settings ?? loaded;
  const showVerifier =
    (!readFactory || !!defaults) && !defaults?.verification.skipIndependentVerification;
  const source = { identity, modelOptions, providers, busy };
  const build = useQueueModel(source);
  const verify = useQueueModel(source, showVerifier);
  const verifying = showVerifier && tab === "verify";
  const active = verifying ? verify : build;
  const other = verifying ? build : verify;
  const fields = (
    <>
      <CarbonSelect
        className="field-name"
        labelText="Provider"
        disabled={busy}
        value={active.choice?.provider ?? ""}
        onChange={(event) => active.select(event.target.value)}
      >
        {queueChoices(providers).map((choice) => (
          <SelectItem key={choice.value} value={choice.value} text={choice.label} />
        ))}
      </CarbonSelect>
      {!active.connected && (
        <ErrorNotice message="This provider disconnected. Choose another provider." />
      )}
      {active.fields}
    </>
  );
  const title = approve ? "Approve and queue" : "Add to Factory queue";
  return (
    <Modal
      title={title}
      busy={busy}
      size="sm"
      closeLabel={`Close ${title}`}
      onClose={onClose}
      footer={
        <>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            type="button"
            variant="primary"
            disabled={
              busy ||
              (!!readFactory && !defaults) ||
              build.pending ||
              !build.connected ||
              verify.pending ||
              !verify.connected
            }
            onClick={() =>
              onQueue({
                ...build.choice,
                ...(verify.choice ? { verifier: verify.choice } : {}),
              })
            }
          >
            {approve ? "Approve and queue" : "Add to queue"}
          </AppButton>
        </>
      }
    >
      <div className="factory-group">
        {error && <ErrorNotice message={error} />}
        <p className="factory-queue-spec">{name}</p>
        {showVerifier ? (
          <>
            <ContentSwitcher
              aria-label="Agent settings"
              size="md"
              selectedIndex={verifying ? 1 : 0}
              onChange={({ name }) => setTab(name === "verify" ? "verify" : "build")}
            >
              <Switch name="build" id={`${id}-build`} aria-controls={id} disabled={busy}>
                Build
              </Switch>
              <Switch name="verify" id={`${id}-verify`} aria-controls={id} disabled={busy}>
                Verify
              </Switch>
            </ContentSwitcher>
            <div className="factory-group" id={id} role="tabpanel" aria-labelledby={`${id}-${tab}`}>
              {fields}
            </div>
          </>
        ) : (
          fields
        )}
        {other.loading ? (
          <p role="status">Loading {verifying ? "Build" : "Verify"} settings…</p>
        ) : (
          (!other.connected || other.pending) && (
            <ErrorNotice
              message={
                verifying
                  ? "Check the settings on the Build tab."
                  : "Check the settings on the Verify tab."
              }
            />
          )
        )}
        {readFactory && loaded === undefined && <p role="status">Loading Factory defaults…</p>}
        {readFactory && loaded === null && (
          <>
            <ErrorNotice message="Could not load the Factory defaults." />
            <AppButton type="button" variant="secondary" onClick={() => setLoaded(undefined)}>
              Retry
            </AppButton>
          </>
        )}
        {defaults?.verification.skipIndependentVerification && (
          <p>Independent verification is off for this project.</p>
        )}
      </div>
    </Modal>
  );
}
