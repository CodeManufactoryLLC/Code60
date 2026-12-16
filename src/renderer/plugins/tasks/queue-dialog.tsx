import { SelectItem } from "@carbon/react";
import { useState } from "react";
import { Button as AppButton, Select as CarbonSelect, ErrorNotice, Modal } from "../../kit.js";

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

/** Add to Factory queue asks which provider builds the spec only when there is a choice to make. */
export const queueAsks = (providers: readonly QueueProvider[] | undefined): boolean =>
  (providers?.length ?? 0) > 1;

/** The choices of Build with: the Factory's own first, then each connected provider. */
export const queueChoices = (providers: readonly QueueProvider[]): QueueChoice[] => [
  { value: "", label: "The Factory's provider" },
  ...providers.map(({ id, name }) => ({ value: id, label: name })),
];

/**
 * Add to Factory queue, when more than one provider is connected: which one builds the spec. The
 * Factory's own provider is its Build with setting, or Code60's default.
 */
export function FactoryQueueDialog({
  name,
  providers,
  busy,
  error,
  onClose,
  onQueue,
}: {
  /** The spec's name. */
  name: string;
  providers: readonly QueueProvider[];
  busy: boolean;
  /** Why the last try failed, if it did. */
  error: string;
  onClose(): void;
  /** Queues the spec with `provider`, or with the Factory's own when it is undefined. */
  onQueue(provider: string | undefined): void;
}) {
  const [provider, setProvider] = useState("");
  return (
    <Modal
      title="Add to Factory queue"
      busy={busy}
      size="sm"
      closeLabel="Close Add to Factory queue"
      onClose={onClose}
      footer={
        <>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            type="button"
            variant="primary"
            disabled={busy}
            onClick={() => onQueue(provider || undefined)}
          >
            Add to queue
          </AppButton>
        </>
      }
    >
      {error && <ErrorNotice message={error} />}
      <p className="factory-queue-spec">{name}</p>
      <CarbonSelect
        labelText="Build with"
        helperText="The Factory's provider is its Build with setting, or Code60's default."
        value={provider}
        onChange={(event) => setProvider(event.target.value)}
      >
        {queueChoices(providers).map((choice) => (
          <SelectItem key={choice.value} value={choice.value} text={choice.label} />
        ))}
      </CarbonSelect>
    </Modal>
  );
}
