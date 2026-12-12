import { DismissibleTag, SelectItem } from "@carbon/react";
import { useId, useState } from "react";
import {
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_TAG_LIMIT,
  type ProjectTaskColumn,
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
import { addTags, type TaskDraft, tagColor, taskDraftProblems } from "./project-tasks-model.js";

/** Create or edit one task. Closing without Save discards the draft. */
export function ProjectTaskDialog({
  editing,
  initial,
  columns,
  knownTags,
  busy,
  error,
  project,
  onSave,
  onClose,
}: {
  editing: boolean;
  initial: TaskDraft;
  columns: readonly ProjectTaskColumn[];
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
  const [typed, setDraft] = useState(initial);
  // Another project's columns can lack the chosen one; the task then goes in its first column.
  const draft = columns.some((column) => column.id === typed.status)
    ? typed
    : { ...typed, status: columns[0]?.id ?? typed.status };
  const [tagText, setTagText] = useState("");
  const [tagProblem, setTagProblem] = useState<string>();
  const [touched, setTouched] = useState<Partial<Record<keyof TaskDraft, boolean>>>({});
  const problems = taskDraftProblems(draft);
  const title = editing ? "Edit task" : "New task";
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
    const next = commitTags();
    if (!next || Object.keys(taskDraftProblems(next)).length) {
      setTouched({ name: true, description: true, status: true, tags: true });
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
            disabled={busy}
            onClick={submit}
          >
            {editing ? "Save" : "Create task"}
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
          onChange={(event) => project.onChoose(event.target.value)}
        >
          {project.projects.map((entry) => (
            <SelectItem key={entry.id} value={entry.id} text={projectLabel(entry.path)} />
          ))}
        </CarbonSelect>
      )}
      <CarbonTextInput
        labelText="Name"
        className="project-task-name"
        value={draft.name}
        maxLength={PROJECT_TASK_NAME_MAX}
        invalid={!!shown("name")}
        invalidText={shown("name")}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        onBlur={() => setTouched({ ...touched, name: true })}
      />
      <CarbonSelect
        labelText="Column"
        value={draft.status}
        onChange={(event) => setDraft({ ...draft, status: event.target.value })}
      >
        {columns.map((column) => (
          <SelectItem key={column.id} value={column.id} text={column.name} />
        ))}
      </CarbonSelect>
      <div className="project-task-tags-field">
        <CarbonTextInput
          labelText="Tags"
          className="project-task-tag-input"
          placeholder={atTagLimit ? "Tag limit reached" : "Add a tag and press Enter"}
          value={tagText}
          disabled={atTagLimit && !tagText}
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
          <ul className="project-task-dialog-tags" aria-label="Tags on this task">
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
      <CarbonTextArea
        labelText="Description"
        hideLabel={false}
        rows={6}
        value={draft.description}
        maxLength={PROJECT_TASK_DESCRIPTION_MAX}
        invalid={!!shown("description")}
        invalidText={shown("description")}
        onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        onBlur={() => setTouched({ ...touched, description: true })}
      />
    </Modal>
  );
}
