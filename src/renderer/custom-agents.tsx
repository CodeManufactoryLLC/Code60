import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { AgentSetupSnapshot, ApplicationClient, CustomAgent } from "../bridge/index.js";
import { GoalFields, goalReady, goalRequest, NEW_GOAL } from "./campaigns/campaign-assistant.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput, Select } from "./carbon/fields.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import {
  type AssistantAction,
  type AssistantManager,
  assistantFailure,
  assistantRequest,
} from "./chat-history-assistants.js";
import type { AssistantRef } from "./chat-history-model.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";

/** One being added to a campaign, and who hears of it once it is saved. */
interface NewAssistant {
  campaign: string;
  onCreated(agent: CustomAgent): void;
}

/** The providers an assistant may run on, as the Providers page has them connected. */
export type AssistantProviders = Pick<AgentSetupSnapshot, "primary" | "enabled" | "providers">;

/**
 * Creates and changes Custom Assistants from Chats: `manager` runs the history's assistant
 * actions, and `editor` is the New or Edit Assistant dialog to render while one is open.
 */
export function useAssistantManager(
  api: ApplicationClient,
  onError: (message: string) => void,
  providers?: AssistantProviders | undefined,
): { manager: AssistantManager | undefined; editor: ReactNode } {
  const [editor, setEditor] = useState<CustomAgent | NewAssistant | "new">();
  /** The provider the edited assistant runs on now, when it has its own. */
  const [runsOn, setRunsOn] = useState<string>();
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = async (action: AssistantAction, assistant: AssistantRef) => {
    if (!api.customAgent) return;
    setPending(true);
    try {
      const result = await api.customAgent(assistantRequest(action, assistant));
      if (alive.current && action === "Edit" && result.agent) {
        setRunsOn(result.provider);
        setEditor(result.agent);
      }
    } catch (cause) {
      if (alive.current) onError(errorMessage(cause, assistantFailure(action)));
    } finally {
      if (alive.current) setPending(false);
    }
  };
  const busy = pending || editor !== undefined;
  return {
    manager: api.customAgent
      ? {
          pending: busy,
          create: () => {
            if (!busy) setEditor("new");
          },
          createIn: (campaign, onCreated) => {
            if (!busy) setEditor({ campaign, onCreated });
          },
          run: (action, assistant) => {
            if (!busy) void run(action, assistant);
          },
        }
      : undefined,
    editor: editor && (
      <AgentEditor
        key={editor === "new" ? "new" : "id" in editor ? editor.id : editor.campaign}
        agent={editor}
        provider={editor !== "new" && "id" in editor ? runsOn : undefined}
        providers={providers}
        api={api}
        onProblem={onError}
        onClose={() => setEditor(undefined)}
      />
    ),
  };
}

/** The provider value the editor starts on: empty for the primary one. */
const ownProvider = (provider: string | undefined, providers: AssistantProviders | undefined) =>
  provider && provider !== providers?.primary ? provider : "";

export function AgentEditor({
  agent: edited,
  provider: current,
  providers,
  api,
  onProblem,
  onClose,
}: {
  agent: CustomAgent | NewAssistant | "new";
  /** The provider an edited assistant runs on now, when it has its own. */
  provider?: string | undefined;
  /** The connected providers; absent, the editor offers no provider choice. */
  providers?: AssistantProviders | undefined;
  api: ApplicationClient;
  /** The assistant is saved, but something asked for with it failed. */
  onProblem?(message: string): void;
  onClose(): void;
}) {
  const id = useId();
  const added = edited !== "new" && !("id" in edited) ? edited : undefined;
  const agent = edited !== "new" && "id" in edited ? edited : "new";
  const [goal, setGoal] = useState(NEW_GOAL);
  const [name, setName] = useState(agent === "new" ? "" : agent.name);
  const [instructions, setInstructions] = useState(agent === "new" ? "" : agent.instructions);
  const initialProvider = ownProvider(current, providers);
  const [provider, setProvider] = useState(initialProvider);
  const [model, setModel] = useState(agent === "new" ? "" : (agent.model ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed =
    agent === "new" ||
    name !== agent.name ||
    instructions !== agent.instructions ||
    provider !== initialProvider ||
    model.trim() !== (agent.model ?? "");
  // An edit sends the whole form, so a provider or model it does not show stays as it was.
  const runsOn = {
    ...(provider ? { provider } : {}),
    ...(model.trim() ? { model: model.trim() } : {}),
  };
  const choices = providers?.enabled.length ? providers : undefined;
  const providerName = (id: string) =>
    providers?.providers.find((each) => each.id === id)?.name ?? id;
  return (
    <Modal
      footer={
        <>
          <AppButton variant="secondary" type="button" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            variant="primary"
            form={id}
            type="submit"
            disabled={
              busy ||
              !changed ||
              !name.trim() ||
              !instructions.trim() ||
              (!!added && !goalReady(goal))
            }
          >
            {added ? "Add" : "Save"}
          </AppButton>
        </>
      }
      className="custom-agent-editor"
      title={added ? "Add Assistant" : agent === "new" ? "New Assistant" : "Edit Assistant"}
      busy={busy}
      onClose={onClose}
    >
      <form
        id={id}
        onSubmit={(event) => {
          event.preventDefault();
          if (!api.customAgent || busy) return;
          setBusy(true);
          setError("");
          const schedule = added && goalRequest(goal);
          void api
            .customAgent(
              agent === "new"
                ? {
                    type: "create",
                    name,
                    instructions,
                    ...runsOn,
                    ...(added ? { campaign: added.campaign } : {}),
                    ...(schedule ? { goal: schedule } : {}),
                  }
                : {
                    type: "edit",
                    id: agent.id,
                    revision: agent.revision,
                    name,
                    instructions,
                    ...runsOn,
                  },
            )
            .then(
              ({ agent: saved, problem }) => {
                onClose();
                if (problem) onProblem?.(problem);
                if (saved) added?.onCreated(saved);
              },
              (cause: unknown) => {
                setError(errorMessage(cause, "Could not save assistant."));
                setBusy(false);
              },
            );
        }}
      >
        <label htmlFor={`${id}-name`}>Name</label>
        <CarbonTextInput
          className="field-name"
          id={`${id}-name`}
          required
          maxLength={120}
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
        />
        {choices && (
          <Select
            labelText="Provider"
            value={provider}
            disabled={busy}
            onChange={(event) => setProvider(event.target.value)}
          >
            <option value="">
              {choices.primary ? `Primary (${providerName(choices.primary)})` : "Primary"}
            </option>
            {choices.enabled
              .filter((id) => id !== choices.primary || id === provider)
              .map((id) => (
                <option key={id} value={id}>
                  {providerName(id)}
                </option>
              ))}
            {provider && !choices.enabled.includes(provider) && (
              <option value={provider}>{providerName(provider)} (not connected)</option>
            )}
          </Select>
        )}
        <CarbonTextInput
          labelText="Model"
          placeholder="The provider's default"
          helperText="As the provider names it, such as in the chat's model menu. Leave it empty for the provider's default."
          maxLength={256}
          value={model}
          disabled={busy}
          onChange={(event) => setModel(event.target.value)}
        />
        {added && <GoalFields value={goal} disabled={busy} onChange={setGoal} />}
        <label htmlFor={`${id}-instructions`}>Special instructions</label>
        <CarbonTextArea
          id={`${id}-instructions`}
          required
          rows={12}
          maxLength={32_000}
          value={instructions}
          disabled={busy}
          onChange={(e) => setInstructions(e.target.value)}
        />
        {error && <ErrorNotice message={error} />}
      </form>
    </Modal>
  );
}
