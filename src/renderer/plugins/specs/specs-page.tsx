import { Select, SelectItem, Tag } from "@carbon/react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  outdatedSpecSteps,
  renderSpecNew,
  renderSpecResync,
  renderSpecReviseStep,
  renderSpecWriteStep,
  type Snapshot,
  SPEC_STEP_LABELS,
  type Spec,
  type SpecList,
  type SpecStep,
  specPlanRunProblems,
  specPlanWorkflow,
  type WorkflowDraft,
  type WorkflowRecord,
} from "../../../bridge/index.js";
import {
  Button as AppButton,
  ChatMarkdown,
  DropdownMenu,
  ErrorNotice,
  errorMessage,
  Icon,
  PageTitle,
  Textarea,
} from "../../kit.js";
import {
  ProjectPicker,
  pluginProjectIdentity,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
} from "../projects.js";
import type { SpecsApi } from "./specs-api.js";
import {
  coverageWarnings,
  followPlanRun,
  movedStep,
  openingStep,
  type PlanRunState,
  type PlanRunView,
  planGrid,
  requirementRows,
  stepNote,
  trackerSteps,
} from "./specs-model.js";

type Loaded<T> =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: T };

/** Loads `load()` whenever `key` changes, dropping answers that arrive after a newer request. */
function useLoaded<T>(key: string | undefined, load: () => Promise<T>, failure: string) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of load.
  useEffect(() => {
    if (key === undefined) return;
    let current = true;
    load().then(
      (value) => current && setLoaded({ state: "ready", value }),
      (cause: unknown) =>
        current &&
        setLoaded({ state: "failed", error: `${failure} ${errorMessage(cause, "Try again.")}` }),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return loaded;
}

/**
 * What the Specs page asks of the application's chats, for an open project. The chat bar shows a
 * spec's chat, and the step controls send their requests to it. `specId` undefined means a chat
 * for a new spec, before it creates its spec.
 */
export interface SpecChat {
  /** The current chat's spec: its id, "new" before it creates one, or null for another chat. */
  current(projectId: string): string | null;
  bar(projectId: string, specId: string | undefined): ReactNode;
  /** Whether the spec's chat can take a request now: it has none, it is busy, or it is ready. */
  status(projectId: string, specId: string | undefined): SpecChatStatus;
  start(projectId: string, specId: string | undefined): Promise<void>;
  send(projectId: string, specId: string | undefined, text: string): Promise<void>;
}

/** The open spec is a spec's id, or this while a new spec chat writes its Intent. */
const NEW = "new";

/**
 * Apps → Specs: a spec assistant chat on the left, and on the right the specs it writes, one step
 * at a time, for the person to approve.
 */
export function SpecsPage({
  api,
  snapshot,
  active,
  focus,
  onOpenProject,
  workflows,
  chat,
}: {
  api: SpecsApi;
  snapshot: Snapshot;
  /** The page is shown; a hidden page closes its menus. */
  active: boolean;
  /** A spec another page asks for: each new request selects its project and the spec. */
  focus?: { project: string; specId: string } | undefined;
  onOpenProject(): void;
  /** The Workflows page: where a plan is reviewed and started, and where its run is shown. */
  workflows?: SpecWorkflows | undefined;
  chat?: SpecChat | undefined;
}) {
  const [chosen, setChosen] = useState<string>();
  const [selectedId, setSelectedId] = useState<string>();
  useEffect(() => {
    if (!focus) return;
    setChosen(focus.project);
    setSelectedId(focus.specId);
  }, [focus]);
  const projects = pluginProjects(snapshot.openProjects ?? [], snapshot.projects ?? []);
  // A project chat writes its specs into the project open in the app, so the page starts there.
  const current = snapshot.projectInstanceId ? `open:${snapshot.projectInstanceId}` : undefined;
  const project = selectedPluginProject(projects, chosen ?? current);
  const identity = pluginProjectIdentity(project, snapshot.databaseEpoch);
  // A chat's write or an approval in any window bumps the revision, so every Specs page re-reads.
  const revision = snapshot.pluginRevisions?.specs ?? 0;
  const identityKey = identity && `${JSON.stringify(identity)}:${revision}`;
  const list = useLoaded<SpecList>(
    identityKey,
    () => (identity ? api.list(identity) : Promise.reject(new Error("Choose a project"))),
    "Could not read specs.",
  );
  const specs = list.state === "ready" ? list.value.specs : [];
  const composing = selectedId === NEW;
  const selected = composing
    ? undefined
    : (specs.find((entry) => entry.id === selectedId) ?? specs[0]);
  const detail = useLoaded<Spec>(
    identityKey && selected && `${identityKey}:${selected.id}:${selected.revision}`,
    () =>
      identity && selected
        ? api.get({ ...identity, id: selected.id })
        : Promise.reject(new Error("Choose a spec")),
    "Could not read the spec.",
  );
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  // Spec chats run in an open project; a recent project has none until it is opened.
  const chatProject = chat ? project?.projectId : undefined;
  const target = selected?.id;

  // A new spec's chat belongs to the spec it creates: open that spec once it is listed. The page
  // waits to see the chat without a spec first, so an older spec chat is never mistaken for it.
  const sawNew = useRef(false);
  const created = chatProject ? chat?.current(chatProject) : undefined;
  useEffect(() => {
    if (!composing) sawNew.current = false;
    else if (created === NEW) sawNew.current = true;
    else if (sawNew.current && created && specs.some((entry) => entry.id === created)) {
      sawNew.current = false;
      setSelectedId(created);
    }
  }, [composing, created, specs]);

  async function act(failure: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await action();
    } catch (cause) {
      setActionError(`${failure} ${errorMessage(cause, "Try again.")}`);
    } finally {
      setBusy(false);
    }
  }

  // Submit on New spec starts the project's new spec chat when it has none, then sends the idea
  // once that chat is selected and ready. One submission at a time, so a double click never starts
  // two chats; the form keeps its text until the idea is sent.
  const submission = useRef<{
    project: string;
    text: string;
    phase: NewSpecSubmitStep;
    resolve(sent: boolean): void;
  } | null>(null);
  const [waitingIdea, setWaitingIdea] = useState(false);
  const finishSubmit = (sent: boolean, failure?: string, cause?: unknown) => {
    const current = submission.current;
    if (!current) return;
    submission.current = null;
    setWaitingIdea(false);
    setBusy(false);
    if (failure) setActionError(`${failure} ${errorMessage(cause, "Try again.")}`);
    current.resolve(sent);
  };
  const sendIdea = (project: string, text: string) => {
    if (!chat || !submission.current) return;
    submission.current.phase = "send";
    chat.send(project, undefined, text).then(
      () => finishSubmit(true),
      (cause: unknown) => finishSubmit(false, "Could not send the idea to the chat.", cause),
    );
  };
  const submitIdea =
    chatProject && chat
      ? (text: string) => {
          if (busy || submission.current) return Promise.resolve(false);
          return new Promise<boolean>((resolve) => {
            const step = newSpecSubmitStep(chat.status(chatProject, undefined));
            submission.current = { project: chatProject, text, phase: step, resolve };
            setBusy(true);
            setActionError("");
            if (step === "send") return sendIdea(chatProject, text);
            setWaitingIdea(true);
            if (step === "start")
              chat.start(chatProject, undefined).catch((cause: unknown) => {
                if (submission.current?.phase !== "send")
                  finishSubmit(false, "Could not start a spec chat.", cause);
              });
          });
        }
      : undefined;
  // Each render sees the latest chats, so the idea goes out as soon as the new chat is ready.
  useEffect(() => {
    const current = submission.current;
    if (!waitingIdea || !chat || !current || current.phase === "send") return;
    if (chat.status(current.project, undefined) === "ready")
      sendIdea(current.project, current.text);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the timer belongs to one wait.
  useEffect(() => {
    if (!waitingIdea) return;
    const timer = setTimeout(
      () =>
        submission.current?.phase !== "send" &&
        finishSubmit(
          false,
          "Could not send the idea to the chat.",
          new Error("The spec chat did not become ready. Try again."),
        ),
      NEW_SPEC_CHAT_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [waitingIdea]);

  const request = (specId: string | undefined) =>
    chatProject && chat
      ? {
          status: chat.status(chatProject, specId),
          send: (text: string) =>
            void act("Could not send the request to the chat.", () =>
              chat.send(chatProject, specId, text),
            ),
        }
      : undefined;

  if (!project)
    return (
      <main className="specs-page" aria-label="Specs">
        <header className="table-controls">
          <PageTitle page="specs" className="table-title" />
        </header>
        <section className="welcome">
          <p>Open a project to see its specs.</p>
          <AppButton variant="primary" onClick={onOpenProject}>
            Open Project
          </AppButton>
        </section>
      </main>
    );

  const spec = detail.state === "ready" && detail.value.id === selected?.id ? detail.value : null;
  const newSpec = composing || (list.state === "ready" && specs.length === 0 && !!chatProject);
  const open = !newSpec ? spec : null;
  const outdated = open ? outdatedSpecSteps(open.steps) : [];
  const resync = open && outdated.length ? request(open.id) : undefined;
  return (
    <main className={chat ? "specs-page specs-page--chat" : "specs-page"} aria-label="Specs">
      {chat && (
        <aside className="specs-chat chat-conversations" aria-labelledby="specs-chat-heading">
          {/* Named for screen readers only, so the chat has the panel's full height. */}
          <h2 id="specs-chat-heading" className="sr-only">
            Spec assistant
          </h2>
          {chatProject ? (
            chat.bar(chatProject, newSpec ? undefined : target)
          ) : (
            <p className="specs-chat-note">
              Open {projectLabel(project.path)} to chat about its specs.
            </p>
          )}
        </aside>
      )}
      <div className="specs-main">
        <header className="table-controls">
          <PageTitle
            page="specs"
            className="table-title"
            actionBarItems={
              <>
                {/* The project and spec in view, labels above their menus. Beside the chat they
                    start at the spec's left edge, in line with New and Delete. */}
                <div className={chat ? "specs-selectors specs-selectors--chat" : "specs-selectors"}>
                  <ProjectPicker
                    projects={projects}
                    project={project}
                    inline={false}
                    onChoose={setChosen}
                  />
                  {projects.length === 1 && (
                    <p className="specs-path" title={project.path}>
                      {projectLabel(project.path)}
                    </p>
                  )}
                  {specs.length > 0 && (
                    <Select
                      id="specs-picker"
                      labelText="Spec"
                      size="sm"
                      value={composing ? NEW : (target ?? "")}
                      onChange={(event) => setSelectedId(event.target.value)}
                    >
                      {composing && <SelectItem value={NEW} text="New spec" />}
                      {specs.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id} text={entry.title} />
                      ))}
                    </Select>
                  )}
                </div>
                {open && resync && (
                  <AppButton
                    variant="secondary"
                    disabled={busy || resync.status !== "ready"}
                    title={RESYNC}
                    onClick={() =>
                      resync.send(
                        renderSpecResync(
                          { specId: open.id, title: open.title },
                          outdated.map((step) => SPEC_STEP_LABELS[step].toLowerCase()),
                        ),
                      )
                    }
                  >
                    Resync
                  </AppButton>
                )}
                {chatProject && chat && (
                  <AppButton
                    variant="primary"
                    disabled={busy || composing}
                    onClick={() =>
                      void act("Could not start a spec chat.", async () => {
                        await chat.start(chatProject, undefined);
                        setSelectedId(NEW);
                      })
                    }
                  >
                    New
                  </AppButton>
                )}
                {open && (
                  <AppButton
                    className="destructive ghost"
                    disabled={busy}
                    aria-label={`Delete ${open.title}`}
                    onClick={() =>
                      void act(`Could not delete ${open.title}.`, async () => {
                        if (!identity) return;
                        const deleted = await api.delete({ ...identity, id: open.id });
                        if (deleted && open.id === selectedId) setSelectedId(undefined);
                      })
                    }
                  >
                    Delete
                  </AppButton>
                )}
              </>
            }
          />
        </header>
        {list.state === "failed" && <ErrorNotice message={list.error} />}
        {actionError && <ErrorNotice message={actionError} />}
        {list.state === "loading" && <p className="empty">Reading specs…</p>}
        {newSpec && <NewSpec busy={busy} onSubmit={submitIdea} />}
        {!newSpec && list.state === "ready" && specs.length === 0 && (
          <section className="welcome">
            <p>
              No specs yet. To start one, ask the chat in {projectLabel(project.path)} to write a
              spec for what you want to build.
            </p>
          </section>
        )}
        {!newSpec && selected && (
          <section className="specs-details" aria-label={selected.title}>
            {detail.state === "failed" && <ErrorNotice message={detail.error} />}
            {!spec && detail.state !== "failed" && <p className="empty">Reading the spec…</p>}
            {spec && (
              <SpecView
                key={spec.id}
                spec={spec}
                busy={busy}
                active={active}
                openLink={api.openWebLink}
                request={request(spec.id)}
                run={
                  identity && workflows
                    ? {
                        open: workflows.open,
                        read: api.readWorkflow,
                        start: () =>
                          workflows.start(specPlanWorkflow(spec), (record) =>
                            api.linkRun({
                              ...identity,
                              id: spec.id,
                              revision: spec.revision,
                              workflowId: record.id,
                            }),
                          ),
                      }
                    : undefined
                }
                onApprove={(step) =>
                  void act(
                    `Could not approve ${SPEC_STEP_LABELS[step].toLowerCase()}.`,
                    async () => {
                      if (!identity) return;
                      await api.approve({
                        ...identity,
                        id: spec.id,
                        revision: spec.revision,
                        step,
                      });
                    },
                  )
                }
              />
            )}
          </section>
        )}
      </div>
    </main>
  );
}

/** The Workflows page, as the Specs page uses it. */
export interface SpecWorkflows {
  open(workflowId: string): void;
  /** Opens the workflow wizard with these tasks; `created` hears which workflow was started. */
  start(
    draft: Pick<WorkflowDraft, "name" | "tasks">,
    created: (record: WorkflowRecord) => Promise<unknown>,
  ): void;
}

/** Running the open spec's plan and following that run. */
export interface SpecRunControls {
  open(workflowId: string): void;
  read: SpecsApi["readWorkflow"];
  start(): void;
}

/** The workflow that runs the plan, read again while it works and the page is shown. */
function usePlanRun(
  workflowId: string | undefined,
  read: SpecsApi["readWorkflow"] | undefined,
  active: boolean,
): PlanRunState | undefined {
  const [state, setState] = useState<{ id: string; run: PlanRunState }>();
  useEffect(() => {
    if (!workflowId || !read || !active) return;
    return followPlanRun(
      () => read(workflowId),
      (run) => setState({ id: workflowId, run }),
    );
  }, [workflowId, read, active]);
  if (!workflowId || !read) return undefined;
  return state?.id === workflowId ? state.run : { state: "loading" };
}

/** The Plan tab's line about running the plan: the button, or how the run stands. */
export function PlanRun({
  spec,
  busy,
  run,
  view,
}: {
  spec: Spec;
  busy: boolean;
  run: SpecRunControls;
  view: PlanRunState | undefined;
}) {
  const problem = specPlanRunProblems(spec)[0];
  const saved = spec.run;
  const again =
    !!saved && view?.state !== "loading" && (view?.state === "failed" || !!view?.value.ended);
  const start = (label: string, variant: "primary" | "secondary") => (
    <AppButton variant={variant} disabled={busy || !!problem} onClick={run.start}>
      {label}
    </AppButton>
  );
  if (!saved)
    return (
      <div className="specs-panel-head">
        <p className="specs-note">
          {problem ??
            "Run plan opens a workflow with these tasks. You choose the repository, review it and start it there."}
        </p>
        <div className="specs-panel-actions">{start("Run plan", "primary")}</div>
      </div>
    );
  return (
    <div className="specs-panel-head">
      <p className="specs-note" role="status">
        {view?.state === "ready"
          ? `Workflow: ${view.value.status}.`
          : view?.state === "failed"
            ? `Could not read the workflow. ${view.error}`
            : "Reading the workflow…"}
        {spec.revision !== saved.revision &&
          " The spec changed after this workflow started, so the workflow may not match it."}
      </p>
      <div className="specs-panel-actions">
        {again && start("Run plan again", "secondary")}
        <AppButton variant="primary" onClick={() => run.open(saved.workflowId)}>
          Open workflow
        </AppButton>
      </div>
    </div>
  );
}

export type SpecChatStatus = "none" | "busy" | "ready";

/** A step control's way to the spec's chat. */
interface ChatRequest {
  status: SpecChatStatus;
  send(text: string): void;
}

/** What Resync does, on its tooltip. */
const RESYNC =
  "Ask the chat to write every step marked out of date again, so each matches the steps before it.";

/** Shown on a step's tab when an earlier step was saved after it. */
const OUTDATED = "An earlier step changed after this one was written. Review it again.";

/** Why the step controls wait when the spec has no chat. While the chat works they just wait. */
const NO_CHAT = "Start the spec chat to use these controls.";

/** How long Submit waits for a new spec chat to start and become ready before it gives up. */
export const NEW_SPEC_CHAT_TIMEOUT_MS = 60_000;

/**
 * What Submit does with an idea, by the New spec chat's status: send it to a ready chat, start a
 * chat when there is none, or wait for a chat that is starting, opening or still working.
 */
export type NewSpecSubmitStep = "send" | "start" | "wait";
export const newSpecSubmitStep = (status: SpecChatStatus): NewSpecSubmitStep =>
  status === "ready" ? "send" : status === "none" ? "start" : "wait";

/** Submit takes any idea while nothing else is in progress; it starts the chat itself. */
export const canSubmitIdea = (busy: boolean, idea: string) => !busy && !!idea.trim();

/** New spec: the idea the chat turns into an Intent. The person may also type it in the chat. */
export function NewSpec({
  busy,
  onSubmit,
}: {
  busy: boolean;
  /** Sends the idea, starting the spec chat first when needed; true once the chat has it. */
  onSubmit?: ((idea: string) => Promise<boolean>) | undefined;
}) {
  const [idea, setIdea] = useState("");
  return (
    <section className="specs-new" aria-label="New spec">
      <h2 className="specs-title">New spec</h2>
      <p>
        Say what you want to build. The chat writes the Intent, and you review it here. You can also
        type the idea in the chat.
      </p>
      <Textarea
        labelText="What do you want to build?"
        hideLabel={false}
        rows={4}
        value={idea}
        onChange={(event) => setIdea(event.target.value)}
      />
      <div className="specs-new-actions">
        <AppButton
          variant="primary"
          disabled={!onSubmit || !canSubmitIdea(busy, idea)}
          onClick={() => {
            const submitted = idea;
            void onSubmit?.(renderSpecNew(submitted)).then((sent) => {
              // Text typed while the idea was on its way stays.
              if (sent) setIdea((current) => (current === submitted ? "" : current));
            });
          }}
        >
          Submit
        </AppButton>
      </div>
    </section>
  );
}

/** One spec: its title, the step tracker and the chosen step's panel with its controls. */
export function SpecView({
  spec,
  busy,
  active = true,
  openLink,
  onApprove,
  request,
  run,
}: {
  spec: Spec;
  busy: boolean;
  /** Absent where the plan cannot be run, such as a page with no Workflows page behind it. */
  run?: SpecRunControls | undefined;
  /** The page is shown; a hidden page closes the step's menu. */
  active?: boolean;
  openLink: SpecsApi["openWebLink"];
  onApprove(step: SpecStep): void;
  request?: ChatRequest | undefined;
}) {
  // The person's choice holds until the spec changes. A chat write or an approval moves the view
  // to the step that now waits, so the person sees what the chat just wrote.
  const [picked, setPicked] = useState<{ step: SpecStep; revision: number }>();
  const step = picked?.revision === spec.revision ? picked.step : openingStep(spec.steps);
  const warnings = coverageWarnings(spec, step);
  const setStep = (next: SpecStep) => setPicked({ step: next, revision: spec.revision });
  const [changes, setChanges] = useState<{ step: SpecStep; text: string } | null>(null);
  const tabs = useRef<Partial<Record<SpecStep, HTMLButtonElement | null>>>({});
  const steps = trackerSteps(spec.steps);
  const note = stepNote(spec.steps, step);
  const label = SPEC_STEP_LABELS[step];
  const ask = { specId: spec.id, title: spec.title, step: label.toLowerCase() };
  const choose = (next: SpecStep) => {
    setStep(next);
    tabs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = movedStep(step, event.key);
    if (!next) return;
    event.preventDefault();
    choose(next);
  };
  const waiting = busy || request?.status !== "ready";
  const planRun = usePlanRun(spec.run?.workflowId, run?.read, active);
  /** A written step's own actions, in its tab: Ask for changes opens that step with the form. */
  const tabMenu = (each: SpecStep) => {
    const kind = stepNote(spec.steps, each).kind;
    if (!request || kind === "write" || kind === "text") return null;
    return (
      <DropdownMenu
        iconOnly
        label={`More actions for ${SPEC_STEP_LABELS[each].toLowerCase()}`}
        active={active}
        disabled={waiting || changes?.step === each}
        items={[
          {
            id: "specs-ask-for-changes",
            label: "Ask for changes",
            run: () => {
              setStep(each);
              setChanges({ step: each, text: "" });
            },
          },
        ]}
      />
    );
  };
  return (
    <article className="specs-spec">
      <div className="specs-tracker" role="tablist" aria-label="Spec steps">
        {steps.map((entry) => {
          const menu = tabMenu(entry.step);
          const cell = ["specs-tab-cell", menu && "specs-tab-cell--menu"];
          if (entry.outdated) cell.push("specs-tab-cell--warning");
          return (
            // The tab and its menu are siblings: a button cannot hold another button.
            <div key={entry.step} role="presentation" className={cell.filter(Boolean).join(" ")}>
              <button
                ref={(element) => {
                  tabs.current[entry.step] = element;
                }}
                type="button"
                role="tab"
                id={`specs-tab-${entry.step}`}
                aria-selected={entry.step === step}
                aria-controls="specs-panel"
                tabIndex={entry.step === step ? 0 : -1}
                className={`specs-tab specs-tab--${entry.state}`}
                data-tooltip={entry.outdated ? OUTDATED : undefined}
                onClick={() => setStep(entry.step)}
                onKeyDown={onKeyDown}
              >
                <span className="specs-tab-bar" aria-hidden="true" />
                <span className="specs-tab-label">
                  <span className="specs-tab-number" aria-hidden="true">
                    {entry.number}
                  </span>
                  {entry.label}
                </span>
                {entry.outdated && (
                  <>
                    <Icon name="warning--alt--filled" className="carbon-icon specs-tab-warning" />
                    <span className="sr-only">. {OUTDATED}</span>
                  </>
                )}
              </button>
              {menu && <div className="specs-tab-menu">{menu}</div>}
            </div>
          );
        })}
      </div>
      <section
        id="specs-panel"
        role="tabpanel"
        aria-labelledby={`specs-tab-${step}`}
        // The plan's table needs the width, so the Plan step has no panel frame or padding; the
        // requirements table runs to the panel's edges.
        className={
          step === "plan"
            ? "specs-panel specs-panel--bare"
            : step === "requirements"
              ? "specs-panel specs-panel--flush"
              : "specs-panel"
        }
      >
        {/* An approved step has no note or action, so its content starts at the top. */}
        {note.kind !== "approved" && (
          <div className="specs-panel-head">
            {note.kind === "text" && <p className="specs-note">{note.text}</p>}
            {note.kind === "write" && !request && (
              <p className="specs-note">Ask the chat to write this step.</p>
            )}
            <div className="specs-panel-actions">
              {note.kind === "write" && request && (
                <AppButton
                  variant="primary"
                  disabled={waiting}
                  onClick={() => request.send(renderSpecWriteStep(ask))}
                >
                  Write {label.toLowerCase()}
                </AppButton>
              )}
              {note.kind === "approve" && (
                <AppButton variant="primary" disabled={busy} onClick={() => onApprove(step)}>
                  Approve
                </AppButton>
              )}
            </div>
          </div>
        )}
        {request?.status === "none" && note.kind !== "text" && (
          <p className="specs-note">{NO_CHAT}</p>
        )}
        {changes?.step === step && request && (
          <div className="specs-changes">
            <Textarea
              labelText={`Changes to ${label.toLowerCase()}`}
              hideLabel={false}
              rows={3}
              value={changes.text}
              onChange={(event) => setChanges({ step, text: event.target.value })}
            />
            <div className="specs-panel-actions">
              <AppButton variant="secondary" onClick={() => setChanges(null)}>
                Cancel
              </AppButton>
              <AppButton
                variant="primary"
                disabled={waiting || !changes.text.trim()}
                onClick={() => {
                  request.send(renderSpecReviseStep(ask, changes.text));
                  setChanges(null);
                }}
              >
                Send to chat
              </AppButton>
            </div>
          </div>
        )}
        {step === "plan" && run && note.kind === "approved" && (
          <PlanRun spec={spec} busy={busy} run={run} view={planRun} />
        )}
        {warnings.length > 0 && (
          <div className="specs-coverage" role="status">
            {warnings.map((warning) => (
              <p key={warning}>
                <Icon name="warning--alt--filled" className="carbon-icon" />
                {warning}
              </p>
            ))}
          </div>
        )}
        <StepContent
          spec={spec}
          step={step}
          openLink={openLink}
          tasks={planRun?.state === "ready" ? planRun.value.tasks : undefined}
        />
      </section>
    </article>
  );
}

function StepContent({
  spec,
  step,
  openLink,
  tasks,
}: {
  spec: Spec;
  step: SpecStep;
  openLink: SpecsApi["openWebLink"];
  tasks?: PlanRunView["tasks"] | undefined;
}) {
  const markdown = (text: string) => <ChatMarkdown text={text} openLink={openLink} />;
  if (spec.steps[step].status === "empty") return null;
  switch (step) {
    case "intent":
      return <blockquote className="specs-intent">{spec.intent}</blockquote>;
    case "requirements":
      return (
        <table className="specs-table">
          {/* No visible header row: the ids and titles speak for themselves. Screen readers still
              get the column names. */}
          <thead className="sr-only">
            <tr>
              <th scope="col">ID</th>
              <th scope="col">Requirement</th>
              <th scope="col">Section</th>
            </tr>
          </thead>
          <tbody>
            {requirementRows(spec).map(({ requirement, state, stateLabel, gaps, dependsOn }) => (
              <tr
                key={requirement.id}
                className={state === "retired" ? "specs-requirement--retired" : undefined}
              >
                <td className="specs-id">{requirement.id}</td>
                <td>
                  <span className="specs-requirement-title">
                    {requirement.title}
                    {stateLabel && (
                      <Tag size="sm" type={state === "draft" ? "blue" : "gray"}>
                        {stateLabel}
                      </Tag>
                    )}
                  </span>
                  <span className="specs-requirement-text">{requirement.text}</span>
                  {dependsOn.length > 0 && (
                    <span className="specs-requirement-text">
                      Depends on {dependsOn.join(", ")}
                    </span>
                  )}
                  {gaps.length > 0 && (
                    <span className="specs-requirement-gap">
                      <Icon name="warning--alt--filled" className="carbon-icon" />
                      {`${gaps.join(". ")}.`}
                    </span>
                  )}
                </td>
                <td className="specs-section">{requirement.section}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "design":
      return spec.design ? (
        <div className="specs-design">
          {markdown(spec.design.summary)}
          {spec.design.sections.map((section) => (
            <section key={section.title} className="specs-design-section">
              <h4>{section.title}</h4>
              {section.requirementIds.length > 0 && (
                <p className="specs-covers">Covers {section.requirementIds.join(", ")}</p>
              )}
              {section.body && markdown(section.body)}
            </section>
          ))}
        </div>
      ) : null;
    case "plan":
      return spec.plan ? <PlanGrid plan={spec.plan} tasks={tasks} /> : null;
  }
}

/** Stages down the side, lanes across the top: tasks in one row run at the same time. */
export function PlanGrid({
  plan,
  tasks,
}: {
  plan: NonNullable<Spec["plan"]>;
  /** Task states of the workflow that runs the plan, by task id. */
  tasks?: PlanRunView["tasks"] | undefined;
}) {
  const grid = planGrid(plan);
  return (
    <div className="specs-plan">
      <table className="specs-plan-grid" aria-label="Plan by stage and lane">
        {/* No visible header row: the cards' columns speak for themselves. Screen readers still get
            the lane names. */}
        <thead className="sr-only">
          <tr>
            <th scope="col" className="specs-plan-stage">
              Stage
            </th>
            {grid.lanes.map((lane) => (
              <th scope="col" key={lane} className="specs-plan-lane">
                {lane}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.stages.map((stage, stageIndex) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: stage names may repeat, and stages keep their order.
            <tr key={stageIndex}>
              <th scope="row" className="specs-plan-stage">
                <span className="specs-plan-stage-name">
                  {stageIndex + 1}. {stage}
                </span>
              </th>
              {grid.lanes.map((lane, laneIndex) => (
                <td key={lane} className="specs-plan-cell">
                  {grid.cells[laneIndex]?.[stageIndex]?.map((task) => {
                    const run = tasks?.get(task.id);
                    return (
                      <div
                        key={task.id}
                        className={run ? "specs-plan-task specs-plan-task--run" : "specs-plan-task"}
                        data-state={run?.state}
                      >
                        {/* Cards share one height, so a long title is cut at three lines (two
                            above a state) and shown whole on hover. */}
                        <span className="specs-plan-task-title" title={`${task.id} ${task.title}`}>
                          <span className="specs-id">{task.id}</span> {task.title}
                        </span>
                        {run && <span className="specs-plan-task-state">{run.label}</span>}
                      </div>
                    );
                  })}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
