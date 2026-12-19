import { DismissibleTag, SelectItem } from "@carbon/react";
import { useId, useState } from "react";
import {
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_TAG_LIMIT,
  type SpecContextItemInput,
} from "../../../bridge/index.js";
import {
  Button as AppButton,
  Select as CarbonSelect,
  Textarea as CarbonTextArea,
  TextInput as CarbonTextInput,
  ErrorNotice,
  Modal,
} from "../../kit.js";
import { type PluginProject, projectLabel } from "../projects.js";
import { PendingContext, type PendingEditor } from "./pending-context.js";
import {
  addTags,
  emptyTaskDraft,
  type TaskDraft,
  tagColor,
  taskDraftProblems,
} from "./project-tasks-model.js";

/**
 * Create or edit one task. A new task always starts in Backlog; moving a task is a separate
 * action. Closing without Save discards the draft.
 */
export function ProjectTaskDialog({
  editing,
  initial,
  knownTags,
  busy,
  error,
  project,
  onSave,
  onClose,
}: {
  editing: boolean;
  initial: TaskDraft;
  /** Tags used elsewhere in the project, offered as suggestions. */
  knownTags: readonly string[];
  busy: boolean;
  error: string;
  /** A choice of project for a new task, when the page shows several projects. */
  project?: { projects: readonly PluginProject[]; value: string; onChoose(id: string): void };
  onSave(draft: TaskDraft): void;
  onClose(): void;
}) {
  const suggestions = useId();
  const [draft, setDraft] = useState<TaskDraft>(() =>
    editing || initial.creationId
      ? initial
      : {
          ...emptyTaskDraft(),
          name: initial.name,
          description: initial.description,
          tags: initial.tags,
        },
  );
  const [editor, setEditor] = useState<PendingEditor>();
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<SpecContextItemInput>>(new Set());
  const destination = project?.projects.find((entry) => entry.id === project.value);
  const blocked = busy || !!editor || !!draft.context?.some((item) => unconfirmed.has(item));
  const [tagText, setTagText] = useState("");
  const [tagProblem, setTagProblem] = useState<string>();
  const [touched, setTouched] = useState<Partial<Record<keyof TaskDraft, boolean>>>({});
  const problems = taskDraftProblems(draft);
  const title = editing ? "Edit spec" : "New spec";
  const shown = (field: keyof TaskDraft) => (touched[field] ? problems[field] : undefined);
  const atTagLimit = draft.tags.length >= PROJECT_TASK_TAG_LIMIT;
  /** Adds what the tag field holds; returns the draft to save, or undefined when text remains. */
  function commitTags(): TaskDraft | undefined {
    if (!tagText.trim()) return draft;
    const added = addTags(draft.tags, tagText);
    const next = { ...draft, tags: added.tags };
    setDraft(next);
    setTagText(added.rest);
    setTagProblem(added.problem);
    return added.rest ? undefined : next;
  }
  function submit() {
    if (blocked) return;
    const next = commitTags();
    if (!next || Object.keys(taskDraftProblems(next)).length) {
      setTouched({ name: true, description: true, tags: true });
      return;
    }
    onSave(next);
  }
  return (
    <Modal
      title={title}
      busy={busy}
      size="md"
      className="project-task-dialog"
      closeLabel={`Close ${title}`}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          submit();
        }
      }}
      footer={
        <>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            type="button"
            variant="primary"
            title="Command or Control with Enter"
            disabled={blocked}
            onClick={submit}
          >
            {editing ? "Save" : "Create"}
          </AppButton>
        </>
      }
    >
      {error && <ErrorNotice message={error} />}
      {project && (
        <CarbonSelect
          labelText="Project"
          value={project.value}
          disabled={busy}
          onChange={(event) => {
            setUnconfirmed(new Set(draft.context?.filter((item) => item.kind === "file")));
            project.onChoose(event.target.value);
          }}
        >
          {project.projects.map((entry) => (
            <SelectItem key={entry.id} value={entry.id} text={projectLabel(entry.path)} />
          ))}
        </CarbonSelect>
      )}
      <CarbonTextInput
        labelText="Name"
        className="project-task-name"
        disabled={busy}
        value={draft.name}
        maxLength={PROJECT_TASK_NAME_MAX}
        invalid={!!shown("name")}
        invalidText={shown("name")}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        onBlur={() => setTouched({ ...touched, name: true })}
      />
      <div className="project-task-tags-field">
        <CarbonTextInput
          labelText="Tags"
          className="project-task-tag-input"
          placeholder={atTagLimit ? "Tag limit reached" : "Add a tag and press Enter"}
          value={tagText}
          disabled={busy || (atTagLimit && !tagText)}
          list={suggestions}
          autoComplete="off"
          invalid={!!(tagProblem ?? shown("tags"))}
          invalidText={tagProblem ?? shown("tags")}
          onChange={(event) => {
            const text = event.target.value;
            setTagProblem(undefined);
            // A typed comma ends a tag; pasted lists with commas add every tag at once.
            if (text.includes(",")) {
              const added = addTags(draft.tags, text);
              setDraft({ ...draft, tags: added.tags });
              setTagText(added.rest);
              setTagProblem(added.problem);
            } else setTagText(text);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              commitTags();
            } else if (event.key === "Backspace" && !tagText && draft.tags.length) {
              setDraft({ ...draft, tags: draft.tags.slice(0, -1) });
            }
          }}
          onBlur={() => {
            commitTags();
            setTouched({ ...touched, tags: true });
          }}
        />
        <datalist id={suggestions}>
          {knownTags
            .filter((tag) => !draft.tags.some((saved) => saved.toLowerCase() === tag.toLowerCase()))
            .map((tag) => (
              <option key={tag} value={tag} />
            ))}
        </datalist>
        {draft.tags.length > 0 && (
          <ul className="project-task-dialog-tags" aria-label="Tags on this spec">
            {draft.tags.map((tag) => (
              <li key={tag}>
                <DismissibleTag
                  size="sm"
                  type={tagColor(tag)}
                  text={tag}
                  title={`Remove ${tag}`}
                  dismissTooltipLabel={`Remove ${tag}`}
                  disabled={busy}
                  onClose={() =>
                    setDraft({ ...draft, tags: draft.tags.filter((entry) => entry !== tag) })
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      {!editing && (
        <CarbonTextArea
          labelText="Description"
          disabled={busy}
          helperText="Starts the spec: its Work Owner writes the intent from it."
          hideLabel={false}
          rows={6}
          value={draft.description}
          maxLength={PROJECT_TASK_DESCRIPTION_MAX}
          invalid={!!shown("description")}
          invalidText={shown("description")}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          onBlur={() => setTouched({ ...touched, description: true })}
        />
      )}
      {!editing && draft.creationId !== undefined && (
        <PendingContext
          items={draft.context}
          editor={editor}
          busy={busy}
          destination={destination && projectLabel(destination.path)}
          unconfirmed={unconfirmed}
          onConfirm={(item) =>
            setUnconfirmed((current) => {
              const next = new Set(current);
              next.delete(item);
              return next;
            })
          }
          onEdit={setEditor}
          onChange={(context) => {
            setDraft({ ...draft, context });
            setEditor(undefined);
          }}
        />
      )}
    </Modal>
  );
}
