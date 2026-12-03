import { useId, useState } from "react";
import {
  PROJECT_TASK_STATUS_LABELS,
  PROJECT_TASK_STATUSES,
  type ProjectTask,
  type ProjectTaskStatus,
} from "../bridge/index.js";
import { DropdownMenu } from "./carbon/dropdown-menu.js";
import type { PageAction } from "./content-page-header.js";
import {
  droppedTask,
  keyboardMoveStatus,
  showsDropPlaceholder,
  TASK_DRAG_TYPE,
  tasksByStatus,
} from "./project-tasks-model.js";

/**
 * Four status columns. Cards move by drag and drop, Alt+Left or Alt+Right while the card's More
 * actions button has focus, or the More actions menu, which also edits and deletes.
 */
export function ProjectTaskBoard({
  tasks,
  active,
  busy,
  actions,
  onMove,
}: {
  tasks: readonly ProjectTask[];
  active: boolean;
  busy: boolean;
  actions(task: ProjectTask): readonly PageAction[];
  onMove(task: ProjectTask, status: ProjectTaskStatus): void;
}) {
  const id = useId();
  const columns = tasksByStatus(tasks);
  const [dragging, setDragging] = useState<string>();
  const [target, setTarget] = useState<ProjectTaskStatus>();
  const [dragHeight, setDragHeight] = useState<number>();
  const draggedStatus = tasks.find((task) => task.id === dragging)?.status;
  const clear = () => {
    setDragging(undefined);
    setTarget(undefined);
    setDragHeight(undefined);
  };
  return (
    <div className="project-task-board">
      {PROJECT_TASK_STATUSES.map((status) => {
        const heading = `${id}-${status}`;
        const entries = columns[status];
        // A dotted outline the size of the dragged card shows where it will land.
        const placeholder = showsDropPlaceholder(status, target, draggedStatus) && (
          <li
            className="project-task-card-placeholder"
            aria-hidden="true"
            style={dragHeight ? { blockSize: dragHeight } : undefined}
          />
        );
        return (
          <section
            key={status}
            className="project-task-column"
            aria-labelledby={heading}
            data-status={status}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(TASK_DRAG_TYPE)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              if (target !== status) setTarget(status);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setTarget(undefined);
            }}
            onDrop={(event) => {
              clear();
              const task = droppedTask(tasks, event.dataTransfer.getData(TASK_DRAG_TYPE));
              if (!task) return;
              event.preventDefault();
              if (task.status !== status) onMove(task, status);
            }}
          >
            <h2 id={heading} className="project-task-column-title">
              {PROJECT_TASK_STATUS_LABELS[status]}{" "}
              <span className="project-task-count">({entries.length})</span>
            </h2>
            {entries.length || placeholder ? (
              <ul className="project-task-cards">
                {entries.map((task) => (
                  <li
                    key={task.id}
                    className={`project-task-card${dragging === task.id ? " project-task-card-dragging" : ""}`}
                    draggable={!busy}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(TASK_DRAG_TYPE, task.id);
                      event.dataTransfer.effectAllowed = "move";
                      setDragging(task.id);
                      setDragHeight(event.currentTarget.getBoundingClientRect().height);
                    }}
                    onDragEnd={clear}
                    onKeyDown={(event) => {
                      // Alt+Arrow from the card's own controls; ignore keys from the open menu,
                      // which is rendered outside the card.
                      if (!busy && event.currentTarget.contains(event.target as Node)) {
                        const next = keyboardMoveStatus(task.status, event);
                        if (!next) return;
                        event.preventDefault();
                        onMove(task, next);
                      }
                    }}
                  >
                    <div className="project-task-card-header">
                      <h3 className="project-task-card-name">{task.name}</h3>
                      <DropdownMenu
                        iconOnly
                        label={`More actions for ${task.name}`}
                        active={active}
                        disabled={busy}
                        items={actions(task)}
                      />
                    </div>
                    {task.description && (
                      <p className="project-task-card-description">{task.description}</p>
                    )}
                  </li>
                ))}
                {placeholder}
              </ul>
            ) : (
              <p className="project-task-empty">No tasks</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
