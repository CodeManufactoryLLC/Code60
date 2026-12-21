import { SelectItem } from "@carbon/react";
import { useEffect, useState } from "react";
import type {
  Factory,
  FactorySettings,
  ModelSettings,
  PluginProjectRequest,
  QueueFactoryTask,
} from "../../../bridge/index.js";
import { Button as AppButton, Select as CarbonSelect, ErrorNotice, Modal } from "../../kit.js";
import { type ReadModels, useBuildModels } from "../build-models.js";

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

/** The choices of Build with: the Factory's own first, then each connected provider. */
export const queueChoices = (providers: readonly QueueProvider[]): QueueChoice[] => [
  { value: "", label: "The Factory's provider" },
  ...providers.map(({ id, name }) => ({ value: id, label: name })),
];

/** A choice belongs to one provider and one model. Changing either clears dependent settings. */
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
  const [provider, setProvider] = useState("");
  const [chosen, setChosen] = useState<ModelSettings>([]);
  const connected = !provider || providers.some((entry) => entry.id === provider);
  const { fields, pending } = useBuildModels({
    identity,
    modelOptions,
    provider,
    connected,
    chosen,
    onChange: setChosen,
    busy,
  });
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
  const [verifier, setVerifier] = useState<QueueBuild["verifier"]>();
  const verifyWith = showVerifier ? verifier : undefined;
  const verifierConnected = !verifyWith || providers.some(({ id }) => id === verifyWith.provider);
  const verify = useBuildModels({
    identity,
    modelOptions,
    provider: verifyWith?.provider ?? "",
    connected: verifierConnected,
    chosen: verifyWith?.modelSettings ?? [],
    onChange: (modelSettings) => {
      if (verifyWith)
        setVerifier({
          provider: verifyWith.provider,
          ...(modelSettings.length ? { modelSettings } : {}),
        });
    },
    busy,
    verifier: true,
  });
  const describe = (choice: Pick<QueueBuild, "provider" | "modelSettings">) =>
    [
      providers.find(({ id }) => id === choice.provider)?.name ?? choice.provider,
      ...(choice.modelSettings?.map(({ value }) => value) ?? []),
    ].join(", ");
  const defaultVerifier = defaults?.verification.verifier;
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
              pending ||
              !connected ||
              (!!readFactory && !defaults) ||
              verify.pending ||
              !verifierConnected
            }
            onClick={() =>
              onQueue({
                ...(provider ? { provider } : {}),
                ...(chosen.length ? { modelSettings: chosen } : {}),
                ...(verifyWith ? { verifier: verifyWith } : {}),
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
        <CarbonSelect
          className="field-name"
          labelText="Build with"
          disabled={busy}
          helperText={
            provider
              ? "This developer choice applies to this build only."
              : defaults?.provider
                ? `Factory default — ${describe(defaults)}`
                : "Choose a provider to select a model, or keep the Factory default."
          }
          value={provider}
          onChange={(event) => {
            setProvider(event.target.value);
            setChosen([]);
          }}
        >
          {queueChoices(providers).map((choice) => (
            <SelectItem key={choice.value} value={choice.value} text={choice.label} />
          ))}
        </CarbonSelect>
        {!connected && (
          <ErrorNotice message="This provider disconnected. Choose another provider." />
        )}
        {fields}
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
        {showVerifier && (
          <>
            <CarbonSelect
              className="field-name"
              labelText="Verify with"
              disabled={busy}
              helperText={
                verifyWith
                  ? "This verifier choice applies to this build only."
                  : defaultVerifier
                    ? `Factory default — ${describe(defaultVerifier)}`
                    : "The verifier uses this build’s developer model and settings."
              }
              value={verifyWith?.provider ?? ""}
              onChange={(event) => {
                const provider = event.target.value;
                setVerifier(provider ? { provider } : undefined);
              }}
            >
              <SelectItem value="" text="Factory verifier default" />
              {providers.map(({ id, name }) => (
                <SelectItem key={id} value={id} text={name} />
              ))}
            </CarbonSelect>
            {!verifierConnected && (
              <ErrorNotice message="The verifier provider disconnected. Choose another provider." />
            )}
            {verify.fields}
          </>
        )}
      </div>
    </Modal>
  );
}
