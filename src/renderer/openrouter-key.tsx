import { useEffect, useId, useMemo, useState } from "react";
import type { ApplicationClient, OpenRouterKeyState } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { TextInput } from "./carbon/fields.js";
import { ErrorNotice } from "./error-notice.js";
import {
  createKeyRowModel,
  type EditableKeyStatus,
  initialKeyRowView,
  type KeyRowState,
  keyRowEditable,
  submitKey,
} from "./openrouter-key-model.js";

const statusText: Record<OpenRouterKeyState["status"], string> = {
  configured: "Saved in your system keychain",
  temporary: "Kept in memory until the backend restarts",
  environment: "Set by environment",
  missing: "Not set",
  locked: "System keychain is locked",
  unavailable: "System keychain is unavailable",
};

const readOnlyText: Partial<Record<KeyRowState, string>> = {
  loading: "Checking…",
  failed: "Could not read the key status. Reload the page to retry.",
  environment: statusText.environment,
};

/**
 * Status with nothing to type or press: while the status is unknown, when reading it failed, and
 * when the operator owns the key through the backend environment.
 */
export function ReadOnlyKeyRow({ state }: { state: KeyRowState }) {
  return (
    <div className="settings-row openrouter-key">
      <span>
        OpenRouter API key
        <small role="status">{readOnlyText[state]}</small>
      </span>
      {/* Most checks end in key entry, so the row keeps that form's height while it waits. */}
      {state === "loading" && <span className="openrouter-key-field-space" aria-hidden="true" />}
    </div>
  );
}

/** Key entry for a status the backend confirmed as editable. The key is never shown. */
export function KeyEntryForm({
  status,
  pending,
  error,
  onSet,
  onClear,
}: {
  status: EditableKeyStatus;
  pending: boolean;
  error: string;
  onSet(key: string, temporary: boolean): void;
  onClear(): void;
}) {
  const formId = useId();
  const [key, setKey] = useState("");
  // Without a usable keychain, Save is the explicit consent to keep the key in backend RAM.
  const noKeychain = status === "locked" || status === "unavailable" || status === "temporary";
  const stored = status === "configured" || status === "temporary";
  return (
    <form
      id={formId}
      className="settings-row openrouter-key"
      aria-label="OpenRouter API key"
      onSubmit={(event) => {
        event.preventDefault();
        if (submitKey(key, noKeychain, onSet)) setKey("");
      }}
    >
      <span>
        OpenRouter API key
        <small role="status">{statusText[status]}</small>
      </span>
      <TextInput
        labelText="New OpenRouter API key"
        aria-label="New OpenRouter API key"
        hideLabel
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        maxLength={512}
        value={key}
        placeholder={stored ? "Replace key" : "sk-or-…"}
        onChange={(event) => setKey(event.target.value)}
      />
      <Button type="submit" form={formId} disabled={pending || !key.trim()}>
        {noKeychain ? "Keep until restart" : "Save"}
      </Button>
      {stored && (
        <Button type="button" className="destructive" disabled={pending} onClick={onClear}>
          Remove
        </Button>
      )}
      {error && <ErrorNotice message={error} />}
    </form>
  );
}

/** Write-only management of the built-in Code60 Agent's OpenRouter key. The key is never shown. */
export function OpenRouterKeyRow({ api }: { api: ApplicationClient }) {
  const [view, setView] = useState(initialKeyRowView);
  const request = api.openRouterKey;
  const model = useMemo(() => (request ? createKeyRowModel(request, setView) : null), [request]);
  useEffect(() => {
    void model?.load();
    return model?.dispose;
  }, [model]);
  if (!model) return null;
  // Key entry appears only once the backend has confirmed a status that can be changed here.
  if (!keyRowEditable(view.state)) return <ReadOnlyKeyRow state={view.state} />;
  return (
    <KeyEntryForm
      status={view.state}
      pending={view.pending}
      error={view.error}
      onSet={model.set}
      onClear={model.clear}
    />
  );
}
