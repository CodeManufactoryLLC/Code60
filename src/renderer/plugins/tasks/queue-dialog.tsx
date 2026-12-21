import { SelectItem } from "@carbon/react";
import { useState } from "react";
import type {
  ModelSettings,
  PluginProjectRequest,
  QueueFactoryTask,
} from "../../../bridge/index.js";
import { Button as AppButton, Select as CarbonSelect, ErrorNotice, Modal } from "../../kit.js";
import { type ReadModels, useBuildModels } from "../build-models.js";

export type QueueBuild = Pick<QueueFactoryTask, "provider" | "modelSettings">;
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
            disabled={busy || pending || !connected}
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
          className="field-name"
          labelText="Build with"
          disabled={busy}
          helperText={
            provider
              ? "This replaces the Factory defaults for this build only."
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
      </div>
    </Modal>
  );
}
