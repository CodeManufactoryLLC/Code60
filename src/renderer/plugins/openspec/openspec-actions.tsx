import { useState } from "react";
import {
  OPENSPEC_CHANGE_NAME,
  type OpenSpecCli,
  type OpenSpecValidation,
} from "../../../bridge/index.js";
import {
  Button as AppButton,
  TextInput as CarbonTextInput,
  ErrorNotice,
  Modal,
} from "../../kit.js";
import { type PluginProject, ProjectPicker } from "../projects.js";

/** Why the command actions are unavailable, or a version note; null when all is well. */
export function cliNote(cli: OpenSpecCli | undefined): string | null {
  if (!cli) return null;
  if (!cli.installed)
    return "Validate, Archive and New change run the openspec command, which was not found. Install it with npm install -g @fission-ai/openspec, then Refresh.";
  const major = (version: string | null) => version?.split(".")[0];
  if (major(cli.version) !== major(cli.tested))
    return `OpenSpec ${cli.version ?? "of an unknown version"} is installed. Code60 was tested with ${cli.tested}, so some results may not show correctly.`;
  return null;
}

/** Problems with a new change's name, as the user types it. */
export function changeNameProblem(name: string, taken: readonly string[]): string | undefined {
  if (!name) return "Enter a name";
  if (name.length > 100) return "Use at most 100 characters";
  if (!OPENSPEC_CHANGE_NAME.test(name))
    return "Use lowercase letters, digits and single dashes, like add-sign-in";
  if (taken.includes(name)) return "A change with this name already exists";
  return undefined;
}

/** New change: a name and an optional one-line description, created with `openspec new change`. */
export function NewChangeDialog({
  taken,
  project,
  busy,
  error,
  onCreate,
  onClose,
}: {
  /** Names of the target project's changes. */
  taken: readonly string[];
  /** While the page lists several projects: which of them gets the change. */
  project?:
    | { projects: readonly PluginProject[]; value: PluginProject; onChoose(id: string): void }
    | undefined;
  busy: boolean;
  error: string;
  onCreate(request: { name: string; description?: string }): void;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [touched, setTouched] = useState(false);
  const problem = changeNameProblem(name, taken);
  function submit() {
    setTouched(true);
    if (problem) return;
    const text = description.trim();
    onCreate(text ? { name, description: text } : { name });
  }
  return (
    <Modal
      title="New change"
      busy={busy}
      size="sm"
      closeLabel="Close New change"
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          submit();
        }
      }}
      footer={
        <>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton type="button" variant="primary" disabled={busy} onClick={submit}>
            Create change
          </AppButton>
        </>
      }
    >
      {error && <ErrorNotice message={error} />}
      {project && (
        <ProjectPicker
          projects={project.projects}
          project={project.value}
          inline={false}
          onChoose={project.onChoose}
        />
      )}
      <CarbonTextInput
        labelText="Name"
        helperText="Lowercase words joined by dashes, like add-sign-in"
        value={name}
        maxLength={100}
        invalid={touched && !!problem}
        invalidText={problem}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => setTouched(true)}
      />
      <CarbonTextInput
        labelText="Description (optional)"
        value={description}
        maxLength={500}
        onChange={(event) => setDescription(event.target.value.replace(/[\r\n]+/g, " "))}
      />
    </Modal>
  );
}

/** What `openspec validate` found, failed items first. */
export function ValidationResults({
  result,
  onClose,
}: {
  result: OpenSpecValidation;
  onClose(): void;
}) {
  const failed = result.items.filter((item) => !item.valid);
  const warned = result.items.filter((item) => item.valid && item.issues.length > 0);
  const summary =
    result.items.length === 0
      ? "OpenSpec found nothing to validate."
      : failed.length === 0
        ? `All ${result.items.length} checked ${result.items.length === 1 ? "item is" : "items are"} valid.`
        : `${failed.length} of ${result.items.length} checked items ${failed.length === 1 ? "has" : "have"} errors.`;
  return (
    <section className="openspec-validation" aria-label="Validation results">
      <header>
        <h2>{summary}</h2>
        <AppButton type="button" variant="quiet" onClick={onClose}>
          Close results
        </AppButton>
      </header>
      {[...failed, ...warned].map((item) => (
        <article key={`${item.type}:${item.id}`}>
          <h3>
            {item.id} <span className="openspec-item-detail">{item.type}</span>
          </h3>
          <ul>
            {item.issues.map((issue) => (
              <li key={`${issue.level}:${issue.path}:${issue.message}`}>
                <span className={`openspec-issue openspec-issue-${issue.level}`}>
                  {issue.level === "error"
                    ? "Error"
                    : issue.level === "warning"
                      ? "Warning"
                      : "Note"}
                </span>
                {issue.path && <code>{issue.path}</code>} {issue.message}
              </li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}
