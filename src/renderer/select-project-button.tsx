import { Button } from "@carbon/react";
import { Icon } from "./icons.js";

/** The one button that opens the Project Selector, the same wherever a project is selected. */
export function SelectProjectButton({
  disabled = false,
  describedBy,
  onClick,
}: {
  disabled?: boolean;
  /** The element that names the project selected now. */
  describedBy?: string | undefined;
  onClick(): void;
}) {
  return (
    <Button
      type="button"
      kind="tertiary"
      size="md"
      className="select-project"
      aria-haspopup="dialog"
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name="folder" />
      Select Project
    </Button>
  );
}
