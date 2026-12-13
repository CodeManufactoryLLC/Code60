import { useEffect, useId, useRef } from "react";
import type { ProjectTask } from "../../../bridge/index.js";
import { Button as AppButton, Icon } from "../../kit.js";
import { TaskTags } from "./project-task-tags.js";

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
 * Read-only task details beside the list, after Carbon's non-modal side panel: the name, status
 * and tags, with Edit for the existing editor and Open spec for the task's spec. Escape or Close
 * closes it; the page returns focus to the task that opened it.
 */
export function ProjectTaskDetails({
  task,
  status,
  focusOnOpen = false,
  onEdit,
  onOpenSpec,
  onClose,
}: {
  task: ProjectTask;
  /** The name of the task's status. */
  status: string;
  /** Moves focus into the panel when it opens or switches task, as after Enter on a row. */
  focusOnOpen?: boolean;
  onEdit(task: ProjectTask): void;
  /** Absent while the Specs plugin is off. */
  onOpenSpec?: ((task: ProjectTask) => void) | undefined;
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
        <dd>{status}</dd>
        <dt>Tags</dt>
        <dd className={task.tags.length ? undefined : "project-task-details-empty"}>
          {task.tags.length ? (
            <TaskTags tags={task.tags} className="project-task-details-tags" />
          ) : (
            "No tags"
          )}
        </dd>
      </dl>
      <div className="project-task-details-actions">
        {onOpenSpec && (
          <AppButton type="button" variant="primary" onClick={() => onOpenSpec(task)}>
            Open spec
          </AppButton>
        )}
        <AppButton type="button" variant="secondary" onClick={() => onEdit(task)}>
          Edit
        </AppButton>
      </div>
    </aside>
  );
}
