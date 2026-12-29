import { Add, ChevronRight, FolderOpen, SettingsAdjust } from "@carbon/icons-react";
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
        variant="quiet"
        className="footer-splash"
        aria-label="Workspace setup"
        disabled={returnDisabled}
        onClick={onReturn}
      >
        <SettingsAdjust aria-hidden="true" />
        Workspace setup
        <ChevronRight aria-hidden="true" />
      </AppButton>
      <AppButton
        type="button"
        variant="quiet"
        className="footer-database footer-database-open"
        disabled={databaseDisabled}
        onClick={() => onDatabase("open")}
      >
        <FolderOpen aria-hidden="true" />
        Open database…
        <ChevronRight aria-hidden="true" />
      </AppButton>
      <AppButton
        type="button"
        variant="quiet"
        className="footer-database footer-database-create"
        disabled={databaseDisabled}
        onClick={() => onDatabase("create")}
      >
        <Add aria-hidden="true" />
        New database…
        <ChevronRight aria-hidden="true" />
      </AppButton>
    </>
  );
}
