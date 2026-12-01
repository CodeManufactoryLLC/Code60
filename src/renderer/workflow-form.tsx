import { useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  type WorkflowDraft,
  type WorkflowDraftReply,
  type WorkflowProviderOption,
  type WorkflowRecord,
  type WorkflowRepository,
  type WorkflowReview,
  workflowDraftReplySchema,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect, TextInput as CarbonTextInput } from "./carbon/fields.js";
import { ChatComposer } from "./chat-composer.js";
import type { TimelineItem } from "./chat-timeline.js";
import { ChatTranscript } from "./chat-transcript.js";
import { Modal } from "./modal.js";
import { emptyWorkflowTask, WorkflowTaskEditor } from "./workflow-task-editor.js";

type Message = { id: string; role: "user" | "assistant"; text: string };
const emptyTask = emptyWorkflowTask;
export function WorkflowForm({
  api,
  initialDefinition,
  providers,
  defaultProvider,
  providerReady,
  active,
  onProvider,
  onCreated,
  onClose,
}: {
  api: ApplicationClient;
  initialDefinition?: WorkflowRecord["definition"] | undefined;
  providers: readonly WorkflowProviderOption[];
  defaultProvider: string | null;
  providerReady: boolean;
  active: boolean;
  onProvider(): void;
  onCreated(record: WorkflowRecord): void;
  onClose(): void;
}) {
  const [formId] = useState(() => randomId());
  const revision = useRef(0);
  const alive = useRef(true);
  const generation = useRef<string | null>(null);
  const [draft, setDraft] = useState<WorkflowDraft>(() => ({
    name: "",
    repositoryToken: randomId(),
    ...(defaultProvider ? { provider: defaultProvider } : {}),
    tasks: [emptyTask()],
    repairs: 2,
    retries: 2,
    autoApprove: true,
    ...structuredClone(initialDefinition),
  }));
  const [repository, setRepository] = useState<WorkflowRepository | null>(null);
  const [review, setReview] = useState<WorkflowReview | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [prompt, setPrompt] = useState("");
  const [chat, setChat] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cancelDraft = () => {
    const requestId = generation.current;
    generation.current = null;
    setGenerating(false);
    void api
      .workflow({ action: "cancelDraft", formId, ...(requestId ? { requestId } : {}) })
      .catch(() => {});
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current = null;
      void api.workflow({ action: "disposeForm", formId }).catch(() => {});
    };
  }, [api, formId]);
  useEffect(() => {
    if (!active || !providerReady) {
      generation.current = null;
      setGenerating(false);
      void api.workflow({ action: "cancelDraft", formId }).catch(() => {});
    }
  }, [active, providerReady, api, formId]);
  const change = (next: WorkflowDraft) => {
    revision.current++;
    setDraft(next);
    setReview(null);
    generation.current = null;
    setGenerating(false);
    void api.workflow({ action: "invalidate", formId, revision: revision.current }).catch(() => {});
  };
  const perform = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (cause) {
      if (alive.current)
        setError(cause instanceof Error ? cause.message : "Workflow action failed");
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const generate = async (text: string) => {
    if (generation.current || !providerReady || !text.trim() || text.length > 16_000) return false;
    const requestId = randomId();
    const ticket = revision.current;
    const conversation = [...messages, { id: randomId(), role: "user" as const, text }].slice(-20);
    setMessages(conversation);
    setPrompt("");
    setError("");
    setGenerating(true);
    generation.current = requestId;
    try {
      const result = workflowDraftReplySchema.parse(
        await api.workflow({
          action: "draft",
          formId,
          revision: ticket,
          requestId,
          ...(repository ? { repositoryToken: repository.token } : {}),
          fields: { name: draft.name, tasks: draft.tasks },
          messages: conversation.map(({ role, text }) => ({ role, text })),
        }),
      ) as WorkflowDraftReply;
      if (!alive.current || generation.current !== requestId || revision.current !== ticket)
        return false;
      setMessages(
        [
          ...conversation,
          { id: randomId(), role: "assistant" as const, text: result.message },
        ].slice(-20),
      );
      if (result.draft) {
        change({ ...draft, ...result.draft });
      }
      return true;
    } catch (cause) {
      if (alive.current && generation.current === requestId) {
        setMessages(messages);
        setPrompt((current) => current || text);
        setError(cause instanceof Error ? cause.message : "Could not create workflow draft");
      }
      return false;
    } finally {
      if (alive.current && generation.current === requestId) {
        setGenerating(false);
        generation.current = null;
      }
    }
  };
  useEffect(() => {
    if (!draft.provider && defaultProvider) {
      setDraft((current) =>
        current.provider ? current : { ...current, provider: defaultProvider },
      );
    }
  }, [draft.provider, defaultProvider]);
  const selectedProvider = draft.provider ?? defaultProvider ?? "";
  const readyProviders = providers.filter((p) => p.ready);
  const providerLabel = (id: string | undefined) => {
    if (!id) return "No verified provider";
    return providers.find((p) => p.id === id)?.name ?? id;
  };
  const closeChat = () => {
    cancelDraft();
    setChat(false);
  };
  return (
    <section className="workflow-form" aria-label="New workflow">
      <div className="workflow-actions">
        <AppButton type="button" disabled={busy} onClick={() => setChat(true)}>
          Create with prompt
        </AppButton>
        <AppButton type="button" disabled={busy} onClick={onClose}>
          Close form
        </AppButton>
      </div>
      <fieldset disabled={busy}>
        <div>
          <CarbonTextInput
            labelText={<>Workflow name</>}
            value={draft.name}
            maxLength={160}
            onChange={(event) => change({ ...draft, name: event.target.value })}
          />
        </div>
        <div className="workflow-actions">
          <CarbonSelect
            id={`${formId}-provider`}
            labelText="Provider"
            value={selectedProvider}
            disabled={!readyProviders.length}
            onChange={(event) => change({ ...draft, provider: event.target.value || undefined })}
          >
            {!readyProviders.length && <option value="">No verified provider</option>}
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id} disabled={!provider.ready}>
                {provider.ready ? provider.name : `${provider.name} (connect in Providers)`}
              </option>
            ))}
          </CarbonSelect>
          {!readyProviders.length && (
            <AppButton type="button" onClick={onProvider}>
              Connect a provider
            </AppButton>
          )}
        </div>
        <div className="workflow-actions">
          <AppButton
            type="button"
            onClick={() =>
              void perform(async () => {
                cancelDraft();
                const choice = (await api.workflow({
                  action: "pickRepository",
                  formId,
                })) as WorkflowRepository | null;
                if (alive.current && choice) {
                  setRepository(choice);
                  change({ ...draft, repositoryToken: choice.token });
                }
              })
            }
          >
            Choose repository
          </AppButton>
          <span>{repository?.label ?? "No repository selected"}</span>
        </div>
        <WorkflowTaskEditor tasks={draft.tasks} onChange={(tasks) => change({ ...draft, tasks })} />
        <div className="workflow-actions">
          <div>
            <CarbonTextInput
              labelText={<>Repairs per worker</>}
              type="number"
              min={0}
              max={30}
              value={draft.repairs}
              onChange={(event) => change({ ...draft, repairs: Number(event.target.value) })}
            />
          </div>
          <div>
            <CarbonTextInput
              labelText={<>Fresh-session retries</>}
              type="number"
              min={0}
              max={30}
              value={draft.retries}
              onChange={(event) => change({ ...draft, retries: Number(event.target.value) })}
            />
          </div>
        </div>
        <div className="workflow-check">
          <CarbonCheckbox
            labelText={<>Automatically approve harness permissions</>}
            checked={draft.autoApprove}
            onChange={(event) => change({ ...draft, autoApprove: event.target.checked })}
          />
        </div>
        <AppButton
          type="button"
          disabled={!repository}
          onClick={() =>
            void perform(async () => {
              const ticket = revision.current;
              const next = (await api.workflow({
                action: "review",
                formId,
                revision: ticket,
                draft,
              })) as WorkflowReview;
              if (alive.current && revision.current === ticket) setReview(next);
            })
          }
        >
          Review workflow
        </AppButton>
      </fieldset>
      {review && (
        <section aria-label="Workflow approval" className="workflow-review">
          <h3>{review.draft.name}</h3>
          <dl>
            <dt>Repository</dt>
            <dd>{review.repository}</dd>
            <dt>Baseline</dt>
            <dd>Current saved files</dd>
            <dt>Execution</dt>
            <dd>Dedicated worktree; continues while the browser is closed</dd>
            <dt>Provider</dt>
            <dd>{providerLabel(review.draft.provider)}</dd>
            <dt>Automatic permission approvals</dt>
            <dd>{review.draft.autoApprove ? "Enabled" : "Disabled"}</dd>
            <dt>Repairs / retries</dt>
            <dd>
              {review.draft.repairs} / {review.draft.retries}
            </dd>
          </dl>
          <ol>
            {review.draft.tasks.map((task, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Reviewed task indices are immutable and task names may repeat.
              <li key={`${formId}-review-${index}`}>
                <strong>{task.name}</strong>
                <pre>{task.instructions}</pre>
                <pre>{task.verify}</pre>
                <pre>{task.checks?.join("\n")}</pre>
              </li>
            ))}
          </ol>
          <AppButton
            type="button"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                const record = (await api.workflow({
                  action: "start",
                  formId,
                  revision: revision.current,
                  approvalId: review.approvalId,
                })) as WorkflowRecord;
                if (alive.current) onCreated(record);
              })
            }
          >
            {busy ? "Starting…" : "Start workflow"}
          </AppButton>
        </section>
      )}
      {error && !chat && <p role="alert">{error}</p>}
      {chat && active && (
        <Modal
          footer={
            !providerReady && (
              <AppButton
                variant="primary"
                type="button"
                onClick={() => {
                  closeChat();
                  onProvider();
                }}
              >
                Connect a provider
              </AppButton>
            )
          }
          title="Create with prompt"
          busy={false}
          onClose={closeChat}
          closeLabel="Close chat"
        >
          {error && <p role="alert">{error}</p>}
          {providerReady && (
            <div className="workflow-draft-chat chat-surface" data-compact>
              <ChatTranscript
                scrollKey="workflow-draft"
                active
                plain
                label="Workflow draft conversation"
                openLink={api.openWebLink}
                items={[
                  ...messages.map(
                    (message, index): TimelineItem =>
                      message.role === "user"
                        ? {
                            kind: "prompt",
                            id: message.id,
                            block: { key: message.id, type: "prompt", text: message.text },
                          }
                        : {
                            kind: "reply",
                            id: message.id,
                            index,
                            at: undefined,
                            block: { key: message.id, type: "message", text: message.text },
                          },
                  ),
                  ...(generating
                    ? [
                        {
                          kind: "status",
                          id: "status",
                          status: {
                            state: "planning",
                            label: "Drafting",
                            active: true,
                            detail: "Host activity: Drafting",
                          },
                        } satisfies TimelineItem,
                      ]
                    : []),
                ]}
                follow={messages.length}
              />
              <ChatComposer
                active
                label="Describe the workflow"
                draft={prompt}
                onEdit={setPrompt}
                onSend={generate}
                canSend={!generating}
                disabled={false}
                focus
                limit={16_000}
                stop={generating ? cancelDraft : undefined}
              />
            </div>
          )}
        </Modal>
      )}
    </section>
  );
}
