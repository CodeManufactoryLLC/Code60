import { Tag } from "@carbon/react";
import { useEffect, useId, useRef } from "react";
import { PROJECT_TASK_STATUS_LABELS, type ProjectTask } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Icon } from "./icons.js";

/** Escape closes the details panel. */
export const closesDetails = (event: { key: string }): boolean => event.key === "Escape";

/** The panel's Close icon button. */
export function DetailsCloseButton({ onClose }: { onClose(): void }) {
  return (
    <AppButton
      type="button"
      className="icon-button"
      aria-label="Close task details"
      data-tooltip="Close"
      onClick={onClose}
    >
      <Icon name="close" />
    </AppButton>
  );
}

/**
 * Read-only task details beside the board or list, after Carbon's non-modal side panel: the
 * name, status and full description, with Edit for the existing editor. Escape or Close
 * closes it; the page returns focus to the task that opened it.
 */
export function ProjectTaskDetails({
  task,
  focusOnOpen = false,
  onEdit,
  onClose,
}: {
  task: ProjectTask;
  /** Moves focus into the panel when it opens or switches task, as after Enter on a card. */
  focusOnOpen?: boolean;
  onEdit(task: ProjectTask): void;
  onClose(): void;
}) {
  const heading = useId();
  const title = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus follows the shown task.
  useEffect(() => {
    if (focusOnOpen) title.current?.focus();
  }, [task.id, focusOnOpen]);
  return (
    <aside
      className="project-task-details"
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (!closesDetails(event)) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="project-task-details-header">
        <h2 id={heading} ref={title} tabIndex={-1} className="project-task-details-name">
          {task.name}
        </h2>
        <DetailsCloseButton onClose={onClose} />
      </header>
      <dl className="project-task-details-fields">
        <dt>Status</dt>
        <dd>
          <Tag size="sm" type="gray">
            {PROJECT_TASK_STATUS_LABELS[task.status]}
          </Tag>
        </dd>
        <dt>Description</dt>
        <dd
          className={`project-task-details-description${task.description ? "" : " project-task-details-empty"}`}
        >
          {task.description || "No description"}
        </dd>
      </dl>
      <div className="project-task-details-actions">
        <AppButton type="button" variant="secondary" onClick={() => onEdit(task)}>
          Edit
        </AppButton>
      </div>
    </aside>
  );
}
