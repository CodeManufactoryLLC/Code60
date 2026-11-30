import { useEffect, useId, useState } from "react";
import type { ApplicationClient, OpenRouterKeyState } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { TextInput } from "./carbon/fields.js";

const statusText: Record<OpenRouterKeyState["status"], string> = {
  configured: "Saved in your system keychain",
  temporary: "Kept in memory until the backend restarts",
  environment: "Set in the backend environment (OPENROUTER_API_KEY); change it there and restart",
  missing: "Not set",
  locked: "System keychain is locked; you can keep a key in memory until restart",
  unavailable: "System keychain is unavailable; you can keep a key in memory until restart",
};

/** The operator owns an environment-supplied key: show its status and offer nothing to change. */
export function EnvironmentKeyRow() {
  return (
    <div className="settings-row openrouter-key">
      <span>
        OpenRouter API key
        <small role="status">{statusText.environment}</small>
      </span>
    </div>
  );
}

/** Write-only management of the built-in Code60 Agent's OpenRouter key. The key is never shown. */
export function OpenRouterKeyRow({ api }: { api: ApplicationClient }) {
  const formId = useId();
  const [status, setStatus] = useState<OpenRouterKeyState["status"] | null>(null);
  const [key, setKey] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void api
      .openRouterKey?.({ action: "status" })
      .then((state) => {
        if (live) setStatus(state.status);
      })
      .catch(() => {
        if (live) setStatus("unavailable");
      });
    return () => {
      live = false;
    };
  }, [api]);
  if (!api.openRouterKey) return null;
  // Without a usable keychain, Save is the explicit consent to keep the key in backend RAM.
  const noKeychain = status === "locked" || status === "unavailable" || status === "temporary";
  const run = async (request: Parameters<NonNullable<ApplicationClient["openRouterKey"]>>[0]) => {
    if (!api.openRouterKey || pending) return;
    setPending(true);
    setError("");
    try {
      setStatus((await api.openRouterKey(request)).status);
      setKey("");
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Could not update the OpenRouter key. Retry.",
      );
    } finally {
      setPending(false);
    }
  };
  if (status === "environment") return <EnvironmentKeyRow />;
  return (
    <form
      id={formId}
      className="settings-row openrouter-key"
      aria-label="OpenRouter API key"
      onSubmit={(event) => {
        event.preventDefault();
        if (key.trim())
          void run({ action: "set", key: key.trim(), ...(noKeychain ? { temporary: true } : {}) });
      }}
    >
      <span>
        OpenRouter API key
        <small role="status">{status ? statusText[status] : "Checking…"}</small>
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
        placeholder={status === "configured" || status === "temporary" ? "Replace key" : "sk-or-…"}
        onChange={(event) => setKey(event.target.value)}
      />
      <Button type="submit" form={formId} disabled={pending || !key.trim()}>
        {noKeychain ? "Keep until restart" : "Save"}
      </Button>
      {(status === "configured" || status === "temporary") && (
        <Button
          type="button"
          className="destructive"
          disabled={pending}
          onClick={() => void run({ action: "clear" })}
        >
          Remove
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
