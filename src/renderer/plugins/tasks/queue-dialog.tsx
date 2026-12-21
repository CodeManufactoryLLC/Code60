import { SelectItem } from "@carbon/react";
import { useEffect, useState } from "react";
import type {
  FactoryModelRequest,
  ModelControls,
  ModelSettings,
  PluginProjectRequest,
  QueueFactoryTask,
} from "../../../bridge/index.js";
import { Button as AppButton, Select as CarbonSelect, ErrorNotice, Modal } from "../../kit.js";

export type QueueBuild = Pick<QueueFactoryTask, "provider" | "modelSettings">;
export type ReadModels = (request: FactoryModelRequest) => Promise<ModelControls>;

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
  approve?: boolean;
  providers: readonly QueueProvider[];
  busy: boolean;
  /** Why the last try failed, if it did. */
  error: string;
  onClose(): void;
  onQueue(build: QueueBuild): void;
}) {
  const [selection, setSelection] = useState<{ provider: string; model?: ModelSettings[number] }>({
    provider: "",
  });
  const { provider, model } = selection;
  const [settings, setSettings] = useState<ModelSettings>([]);
  const [controls, setControls] = useState<ModelControls>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const { projectId, databaseEpoch } = identity;
  const connected = !provider || providers.some((entry) => entry.id === provider);
  useEffect(() => {
    const { provider, model } = selection;
    if (!provider || !connected || !modelOptions) return;
    let active = true;
    setLoading(true);
    setFailed(false);
    modelOptions({
      projectId,
      databaseEpoch,
      provider,
      ...(model ? { modelSettings: [model] } : {}),
    }).then(
      (choices) => {
        if (!active) return;
        setControls(choices);
        setLoading(false);
      },
      () => {
        if (!active) return;
        setFailed(true);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, databaseEpoch, connected, selection, modelOptions]);
  const chooseProvider = (value: string) => {
    setSelection({ provider: value });
    setSettings([]);
    setControls([]);
    setFailed(false);
    setLoading(false);
  };
  const chosen = model ? [model, ...settings] : settings;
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
            disabled={busy || loading || !connected || (failed && !!model)}
            onClick={() =>
              onQueue({
                ...(provider ? { provider } : {}),
                ...(chosen.length ? { modelSettings: chosen } : {}),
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
          labelText="Build with"
          disabled={busy}
          helperText={
            provider
              ? "These settings apply to this build only."
              : "Choose a provider to select a model, or keep the Factory default."
          }
          value={provider}
          onChange={(event) => chooseProvider(event.target.value)}
        >
          {queueChoices(providers).map((choice) => (
            <SelectItem key={choice.value} value={choice.value} text={choice.label} />
          ))}
        </CarbonSelect>
        {!connected && (
          <ErrorNotice message="This provider disconnected. Choose another provider." />
        )}
        {connected && loading && <p role="status">Loading model settings…</p>}
        {connected && failed && (
          <>
            <ErrorNotice
              message={
                model
                  ? "Could not confirm the model. Retry or choose another model."
                  : "Could not load model settings. Retry or use the provider defaults."
              }
            />
            <AppButton
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setSelection({ ...selection })}
            >
              Retry
            </AppButton>
          </>
        )}
        {provider && connected && !loading && !failed && controls.length === 0 && (
          <p role="status">This provider offers no model settings.</p>
        )}
        {connected &&
          controls.map((control) => {
            const isModel = control.category === "model";
            if (!isModel && (loading || failed)) return null;
            const current = control.options.find((option) => option.value === control.currentValue);
            return (
              <CarbonSelect
                key={control.id}
                labelText={control.name}
                disabled={busy || loading}
                value={chosen.find((item) => item.configId === control.id)?.value ?? ""}
                onChange={(event) => {
                  const value = event.target.value;
                  const next = { configId: control.id, category: control.category, value };
                  if (isModel) {
                    setSelection(value ? { provider, model: next } : { provider });
                    setSettings([]);
                  } else {
                    const rest = settings.filter((item) => item.configId !== control.id);
                    setSettings(value ? [...rest, next] : rest);
                  }
                }}
              >
                <SelectItem
                  value=""
                  text={
                    current && !isModel ? `Provider default (${current.name})` : "Provider default"
                  }
                />
                {control.options.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    text={option.group ? `${option.group} / ${option.name}` : option.name}
                  />
                ))}
              </CarbonSelect>
            );
          })}
      </div>
    </Modal>
  );
}
