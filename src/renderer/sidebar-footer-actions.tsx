import type { DatabaseMode } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";

export function SidebarFooterActions({
  returnDisabled,
  databaseDisabled,
  onReturn,
  onDatabase,
}: {
  returnDisabled: boolean;
  databaseDisabled: boolean;
  onReturn(): void;
  onDatabase(mode: DatabaseMode): void;
}) {
  return (
    <>
      <AppButton
        type="button"
        className="footer-splash"
        aria-label="Workspace setup"
        disabled={returnDisabled}
        onClick={onReturn}
      >
        Workspace setup
      </AppButton>
      <AppButton
        type="button"
        className="footer-database footer-database-open"
        disabled={databaseDisabled}
        onClick={() => onDatabase("open")}
      >
        Open database…
      </AppButton>
      <AppButton
        type="button"
        className="footer-database footer-database-create"
        disabled={databaseDisabled}
        onClick={() => onDatabase("create")}
      >
        New database…
      </AppButton>
    </>
  );
}
