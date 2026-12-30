import { useState } from "react";
import type { BrowserSession, DesktopRequest } from "../bridge/index.js";
import { browserRequest } from "./browser-client.js";
import { Button } from "./carbon/button.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { PAGE_VERSION } from "./page-version.js";

const request = <T,>(action: "request" | "wait" | "cancel", id?: string) =>
  browserRequest<T>("/api/desktop-approval", null, {
    action,
    ...(id ? { id } : {}),
    version: PAGE_VERSION,
  });

export function AskDesktop({
  onPair,
  onUseKey,
}: {
  onPair(session: BrowserSession): void;
  onUseKey(): void;
}) {
  const [pending, setPending] = useState<DesktopRequest>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ask = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await request<DesktopRequest>("request");
      setPending(next);
      onPair(await request<BrowserSession>("wait", next.id));
    } catch (cause) {
      setError(errorMessage(cause, "Could not reach Desktop. Try again."));
    } finally {
      setPending(undefined);
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!pending) return;
    try {
      // The original wait resolves with the definitive decision, even if
      // Desktop approved just before the cancellation arrived.
      await request("cancel", pending.id);
    } catch {
      setError("Could not confirm cancellation. Check Desktop.");
    }
  };
  return (
    <div className="ask-desktop">
      {pending ? (
        <>
          <p>
            On Desktop, open <strong>Remote Access</strong>. Choose <strong>Allow</strong> only if
            you see the same number.
          </p>
          <output aria-label="Request number" className="approval-number">
            {pending.number}
          </output>
          <p role="status">Waiting for Desktop. This request lasts one minute.</p>
          <Button variant="secondary" onClick={() => void cancel()}>
            Cancel request
          </Button>
        </>
      ) : (
        <>
          <p>Ask Desktop to let this browser access your files and terminal.</p>
          <Button variant="primary" disabled={busy} onClick={() => void ask()}>
            Request access
          </Button>
          <Button className="small" disabled={busy} onClick={onUseKey}>
            Use an access key instead
          </Button>
        </>
      )}
      {error && <ErrorNotice message={error} />}
    </div>
  );
}
