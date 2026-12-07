import { Tag } from "@carbon/react";
import { type CSSProperties, Fragment, useEffect, useId, useRef, useState } from "react";
import type { ProjectTask, ProjectTaskColumn, ProjectTaskStatus } from "../../../bridge/index.js";
import { Button as AppButton, DropdownMenu, Icon } from "../../kit.js";
import {
  CARD_CONTROL_SELECTOR,
  type CardRect,
  cardClickOpens,
  columnName,
  columnTasks,
  dropIndex,
  droppedTask,
  keyboardPlace,
  placeholderSlot,
  TASK_DRAG_TYPE,
  type TaskAction,
  type TaskPlace,
  tagColor,
  tasksByStatus,
} from "./project-tasks-model.js";

/** A task's custom tags, in the order they were added. */
export function TaskTags({ tags, className }: { tags: readonly string[]; className: string }) {
  if (!tags.length) return null;
  return (
    <ul className={className} aria-label="Tags">
      {tags.map((tag) => (
        <li key={tag}>
          <Tag size="sm" type={tagColor(tag)} title={tag}>
            {tag}
          </Tag>
        </li>
      ))}
    </ul>
  );
}

const cardRects = (column: HTMLElement): CardRect[] =>
  [...column.querySelectorAll<HTMLElement>("[data-task-id]")].map((card) => {
    const bounds = card.getBoundingClientRect();
    return { id: card.dataset.taskId ?? "", top: bounds.top, height: bounds.height };
  });

/**
 * The project's columns, then New column. A card opens its details on click or Enter. Cards
 * move to an exact position by drag and drop, Alt+Arrow keys while the card or its More
 * actions button has focus, or the More actions menu, which also edits and deletes. Each
 * column's More actions renames, moves or deletes it.
 */
export function ProjectTaskBoard({
  columns,
  tasks,
  active,
  busy,
  actions,
  columnActions,
  addColumnDisabled,
  onAddColumn,
  onPlace,
  onOpen,
}: {
  columns: readonly ProjectTaskColumn[];
  tasks: readonly ProjectTask[];
  active: boolean;
  busy: boolean;
  /** Grouped menu actions for a card, given the cards of its column. */
  actions(task: ProjectTask, column: readonly ProjectTask[]): readonly (readonly TaskAction[])[];
  columnActions(column: ProjectTaskColumn): readonly (readonly TaskAction[])[];
  addColumnDisabled: boolean;
  onAddColumn(): void;
  onPlace(task: ProjectTask, status: ProjectTaskStatus, index: number): void;
  /** `keyboard` is true after Enter, so the panel can take focus. */
  onOpen(task: ProjectTask, keyboard: boolean): void;
}) {
  const id = useId();
  const board = useRef<HTMLDivElement>(null);
  const grouped = tasksByStatus(tasks, columns);
  const [dragging, setDragging] = useState<string>();
  const [target, setTarget] = useState<TaskPlace>();
  const [dragHeight, setDragHeight] = useState<number>();
  // Set when a press turns into a drag, so the click that may follow does not open details.
  const dragStarted = useRef(false);
  // The card a keyboard or menu move should keep focused once the board re-renders.
  const [focusId, setFocusId] = useState<string>();
  const dragged = tasks.find((task) => task.id === dragging);
  const clear = () => {
    setDragging(undefined);
    setTarget(undefined);
    setDragHeight(undefined);
  };
  const place = (task: ProjectTask, status: ProjectTaskStatus, index: number) => {
    setFocusId(task.id);
    onPlace(task, status, index);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: tasks and busy mark each re-render after a move.
  useEffect(() => {
    if (!focusId) return;
    const card = board.current?.querySelector<HTMLElement>(
      `[data-task-id="${CSS.escape(focusId)}"]`,
    );
    card?.focus();
    // Keep focusing until the save settles, since closing the menu returns focus to its button.
    if (!busy) setFocusId(undefined);
  }, [focusId, tasks, busy]);
  return (
    <div
      className="project-task-board"
      ref={board}
      style={{ "--project-task-columns": columns.length } as CSSProperties}
    >
      {columns.map((column) => {
        const status = column.id;
        const heading = `${id}-${status}`;
        const entries = columnTasks(grouped, status);
        const slot = placeholderSlot(entries, status, target, dragged);
        // A dotted outline the size of the dragged card shows where it will land.
        const placeholder = (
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
              const index = dropIndex(cardRects(event.currentTarget), event.clientY, dragging);
              if (target?.status !== status || target.index !== index) setTarget({ status, index });
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setTarget(undefined);
            }}
            onDrop={(event) => {
              const index = dropIndex(cardRects(event.currentTarget), event.clientY, dragging);
              clear();
              const task = droppedTask(tasks, event.dataTransfer.getData(TASK_DRAG_TYPE));
              if (!task) return;
              event.preventDefault();
              onPlace(task, status, index);
            }}
          >
            <div className="project-task-column-header">
              <h2 id={heading} className="project-task-column-title">
                {column.name} <span className="project-task-count">({entries.length})</span>
              </h2>
              <DropdownMenu
                iconOnly
                label={`More actions for column ${column.name}`}
                active={active}
                disabled={busy}
                groups={columnActions(column)}
              />
            </div>
            {entries.length || slot !== undefined ? (
              <ul className="project-task-cards">
                {entries.map((task, index) => (
                  <Fragment key={task.id}>
                    {slot === index && placeholder}
                    <li
                      className={`project-task-card${dragging === task.id ? " project-task-card-dragging" : ""}`}
                      data-task-id={task.id}
                      // biome-ignore lint/a11y/noNoninteractiveTabindex: a card is a focusable item that opens its details and moves with Alt+Arrow keys.
                      tabIndex={0}
                      aria-label={[task.name, columnName(columns, status), ...task.tags].join(", ")}
                      draggable={!busy}
                      onPointerDown={() => {
                        dragStarted.current = false;
                      }}
                      onDragStart={(event) => {
                        dragStarted.current = true;
                        event.dataTransfer.setData(TASK_DRAG_TYPE, task.id);
                        event.dataTransfer.effectAllowed = "move";
                        setDragging(task.id);
                        setDragHeight(event.currentTarget.getBoundingClientRect().height);
                      }}
                      onDragEnd={clear}
                      onClick={(event) => {
                        const element = event.target instanceof Element ? event.target : null;
                        const opens = cardClickOpens({
                          dragged: dragStarted.current,
                          // Menu items render outside the card but their events bubble here.
                          inCard: !!element && event.currentTarget.contains(element),
                          fromControl: !!element?.closest(CARD_CONTROL_SELECTOR),
                        });
                        dragStarted.current = false;
                        if (opens) onOpen(task, false);
                      }}
                      onKeyDown={(event) => {
                        // Keys from the open menu, which is rendered outside the card, are ignored.
                        if (!event.currentTarget.contains(event.target as Node)) return;
                        if (event.key === "Enter" && event.target === event.currentTarget) {
                          event.preventDefault();
                          onOpen(task, true);
                          return;
                        }
                        if (busy || !event.altKey || !event.key.startsWith("Arrow")) return;
                        // Alt+Arrow at an edge leaves the card where it is.
                        event.preventDefault();
                        const next = keyboardPlace(entries, { ...task, status }, event, columns);
                        if (next) place(task, next.status, next.index);
                      }}
                    >
                      <div className="project-task-card-header">
                        <h3 className="project-task-card-name">{task.name}</h3>
                        <DropdownMenu
                          iconOnly
                          label={`More actions for ${task.name}`}
                          active={active}
                          disabled={busy}
                          groups={actions(task, entries).map((group) =>
                            group.map((action) =>
                              action.places
                                ? {
                                    ...action,
                                    run: () => {
                                      setFocusId(task.id);
                                      action.run();
                                    },
                                  }
                                : action,
                            ),
                          )}
                        />
                      </div>
                      {task.description && (
                        <p className="project-task-card-description">{task.description}</p>
                      )}
                      <TaskTags tags={task.tags} className="project-task-card-tags" />
                    </li>
                  </Fragment>
                ))}
                {slot === entries.length && placeholder}
              </ul>
            ) : (
              <p className="project-task-empty">No tasks</p>
            )}
          </section>
        );
      })}
      <div className="project-task-column-add">
        <AppButton
          type="button"
          variant="quiet"
          disabled={busy || addColumnDisabled}
          onClick={onAddColumn}
        >
          <Icon name="add" />
          New column
        </AppButton>
      </div>
    </div>
  );
}
