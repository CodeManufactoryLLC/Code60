import type { DatabaseMode } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";

/** The two database actions, each opening the host chooser directly (like File > Open and New). */
export function DatabaseActions({
  disabled,
  onConnect,
}: {
  disabled: boolean;
  onConnect(mode: DatabaseMode): void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: This group contains actions, not form inputs.
    <div className="button-group database-actions" role="group" aria-label="Database">
      <AppButton
        type="button"
        variant="primary"
        disabled={disabled}
        onClick={() => onConnect("open")}
      >
        Open database…
      </AppButton>
      <AppButton
        type="button"
        variant="secondary"
        disabled={disabled}
        onClick={() => onConnect("create")}
      >
        New database…
      </AppButton>
    </div>
  );
}
