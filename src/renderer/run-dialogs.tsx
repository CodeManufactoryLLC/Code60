import { type ReactNode, useId, useRef, useState } from "react";
import type { Snapshot, StartRequest } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect, TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import { type PluginProject, ProjectPicker, selectedPluginProject } from "./plugins/index.js";

const kinds = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
];
export function NewSession(props: {
  snapshot: Snapshot;
  /** Every known project; the session starts in the one chosen here. */
  projects: readonly PluginProject[];
  initialProject?: string | undefined;
  busy: boolean;
  error: string;
  onClose(): void;
  /** The request names the chosen project by its stored ID. */
  onStart(request: StartRequest & { projectId: string }): Promise<void>;
}) {
  const [chosenProject, setChosenProject] = useState(props.initialProject);
  const project = selectedPluginProject(props.projects, chosenProject);
  return (
    <NewRun
      snapshot={props.snapshot}
      busy={props.busy}
      error={props.error}
      onClose={props.onClose}
      projectPicker={
        <ProjectPicker
          projects={props.projects}
          project={project}
          inline={false}
          className="new-session-project"
          onChoose={setChosenProject}
        />
      }
      startDisabled={!project}
      onStart={async (request) => {
        if (!project) return;
        await props.onStart({ ...request, projectId: project.id });
      }}
    />
  );
}

export function NewRun({
  snapshot,
  busy,
  error,
  onClose,
  onStart,
  initial,
  projectPicker,
  startDisabled = false,
}: {
  snapshot: Snapshot;
  busy: boolean;
  error: string;
  onClose(): void;
  initial?: StartRequest | undefined;
  /** Shown above the prompt, for choosing where the sessions start. */
  projectPicker?: ReactNode;
  startDisabled?: boolean;
  onStart(request: StartRequest): Promise<void>;
}) {
  const formId = useId();
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [agents, setAgents] = useState(
    (initial?.agents ?? [snapshot.defaultAgent]).map((name, id) => ({ id, name })),
  );
  const nextAgentId = useRef(agents.length);
  const [parallel, setParallel] = useState(initial?.parallel ?? "");
  const [base, setBase] = useState(initial?.base ?? "");
  const [timeout, setTimeoutValue] = useState(initial?.turnTimeout ?? "");
  const [allow, setAllow] = useState<string[]>(initial?.allow ?? []);
  const [allowAll, setAllowAll] = useState(initial?.allowAll ?? false);
  const request = (): StartRequest => ({
    agents: agents.map((agent) => agent.name),
    allow,
    allowAll,
    ...(prompt.trim() ? { prompt } : {}),
    ...(parallel ? { parallel } : {}),
    ...(base ? { base } : {}),
    ...(timeout ? { turnTimeout: timeout } : {}),
  });
  const unavailable = agents.filter((agent) => !snapshot.agents.includes(agent.name));
  return (
    <Modal
      footer={
        <>
          <AppButton variant="secondary" type="button" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            form={formId}
            type="submit"
            className="primary"
            disabled={busy || startDisabled || !agents[0] || unavailable.length > 0}
          >
            {busy ? "Starting…" : "Start agents"}
          </AppButton>
        </>
      }
      title="New agent sessions"
      busy={busy}
      onClose={onClose}
      closeLabel="Close new run"
      initialFocus="[data-initial-focus]"
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void onStart(request());
        }}
      >
        {unavailable.length > 0 && (
          <ErrorNotice
            message={`Unavailable: ${[...new Set(unavailable.map((agent) => agent.name))].join(", ")}`}
          />
        )}
        {error && <ErrorNotice message={error} />}
        <fieldset disabled={busy}>
          {projectPicker}
          <div>
            <CarbonTextArea
              labelText={
                <>
                  Task prompt <span className="muted">(optional)</span>
                </>
              }
              data-initial-focus
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Task"
              rows={5}
            />
          </div>
          <p className="field-label">Agents</p>
          {agents.map((agent, index) => (
            <div className="agent-row" key={agent.id}>
              <CarbonSelect
                aria-label={`Agent ${index + 1}`}
                value={agent.name}
                onChange={(event) =>
                  setAgents((current) =>
                    current.map((item) =>
                      item.id === agent.id ? { ...item, name: event.target.value } : item,
                    ),
                  )
                }
              >
                {!snapshot.agents.includes(agent.name) && (
                  <option value={agent.name}>{agent.name} (unavailable)</option>
                )}
                {snapshot.agents.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </CarbonSelect>
              {agents.length > 1 && (
                <AppButton
                  type="button"
                  aria-label={`Remove agent ${index + 1}`}
                  onClick={() =>
                    setAgents((current) => current.filter((item) => item.id !== agent.id))
                  }
                >
                  Remove
                </AppButton>
              )}
            </div>
          ))}
          <AppButton
            type="button"
            disabled={agents.length >= 32}
            onClick={() => {
              const entry = { id: nextAgentId.current++, name: snapshot.defaultAgent };
              setAgents((current) => [...current, entry]);
            }}
          >
            <Icon name="add" /> Add agent
          </AppButton>
          <div className="space-top">
            <CarbonTextInput
              className="field-count"
              labelText={<>{agents.length === 1 ? "Parallel copies" : "Maximum active runs"}</>}
              type="number"
              min="1"
              max={agents.length === 1 ? 32 : undefined}
              value={parallel}
              placeholder={agents.length === 1 ? "1" : String(snapshot.maxParallel)}
              onChange={(event) => setParallel(event.target.value)}
            />
          </div>
          <details>
            <summary>Advanced options</summary>
            <div className="form-grid">
              <div>
                <CarbonTextInput
                  labelText={<>Base revision</>}
                  value={base}
                  placeholder="HEAD"
                  onChange={(event) => setBase(event.target.value)}
                />
              </div>
              <div>
                <CarbonTextInput
                  className="field-count"
                  labelText={<>Turn timeout</>}
                  value={timeout}
                  placeholder={snapshot.turnTimeout}
                  onChange={(event) => setTimeoutValue(event.target.value)}
                />
              </div>
            </div>
            <div className="permission-grid">
              {kinds.map((kind) => (
                <div key={kind} className="check-label">
                  <CarbonCheckbox
                    labelText={<>Allow {kind}</>}
                    checked={allow.includes(kind)}
                    onChange={(event) =>
                      setAllow((current) =>
                        event.target.checked
                          ? [...current, kind]
                          : current.filter((item) => item !== kind),
                      )
                    }
                  />
                </div>
              ))}
            </div>
            <div className="check-label danger-text">
              <CarbonCheckbox
                labelText={<>Code60 auto-approval</>}
                checked={allowAll}
                onChange={(event) => setAllowAll(event.target.checked)}
              />
            </div>
          </details>
        </fieldset>
      </form>
    </Modal>
  );
}
