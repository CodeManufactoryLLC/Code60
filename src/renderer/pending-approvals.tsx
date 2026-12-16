import { useState } from "react";
import type { Action } from "../bridge/index.js";
import type { PendingPermission, SessionApproval } from "../core/index.js";

import { Button } from "./carbon/button.js";
import { Surface as Card } from "./carbon/surfaces.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";

/**
 * What a permission request asks a person to approve: its heading and the text to read. A Code
 * Mode script is shown in full, and its heading says the one answer covers its tool calls.
 */
export function approvalText(request: Pick<PendingPermission, "kind" | "title" | "script">) {
  return request.script === undefined
    ? { heading: `Approval needed / ${request.kind}`, body: request.title }
    : {
        heading: "Approval needed / script",
        body: request.script,
      };
}

/** A person's answer to one pending ask. */
export type ApprovalAnswer = "allow" | "allow-session" | "deny";

/**
 * The answers offered for one ask, in the order shown: Deny, then "Allow for this session" only
 * where Code60 may hold such a rule (`SEC-2.2.7`), then the primary Allow once. No answer ever
 * names a provider's always option (`SEC-2.2.1`).
 */
export function approvalActions(
  request: Pick<PendingPermission, "allowForSession">,
): readonly { answer: ApprovalAnswer; label: string; emphasis: "low" | "medium" | "high" }[] {
  return [
    { answer: "deny", label: "Deny", emphasis: "low" },
    ...(request.allowForSession
      ? [
          {
            answer: "allow-session" as const,
            label: "Allow for this session",
            emphasis: "medium" as const,
          },
        ]
      : []),
    { answer: "allow", label: "Allow once", emphasis: "high" },
  ];
}

export function PendingApprovals({
  requests,
  sessionApprovals = [],
  onAnswer,
}: {
  requests: readonly PendingPermission[];
  /** Requests allowed for this session, each with a way to stop allowing it. */
  sessionApprovals?: readonly SessionApproval[] | undefined;
  onAnswer(id: string, answer: Extract<Action, { type: "permission" }>["answer"]): Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const answer = async (...args: Parameters<typeof onAnswer>) => {
    setBusy(true);
    setError("");
    try {
      await onAnswer(...args);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  if (!requests.length && !sessionApprovals.length) return null;
  return (
    <section className="approvals" aria-label="Pending approvals">
      {requests.map((request) => (
        <Card className="approval" key={request.id}>
          <div>
            <strong>{approvalText(request).heading}</strong>
            <pre>{approvalText(request).body}</pre>
          </div>
          {approvalActions(request).map((action) => (
            <Button
              key={action.answer}
              type="button"
              {...(action.emphasis === "high"
                ? { variant: "primary" as const, className: "primary" }
                : action.emphasis === "medium"
                  ? { variant: "secondary" as const }
                  : {})}
              disabled={busy}
              onClick={() => void answer(request.id, action.answer)}
            >
              {action.label}
            </Button>
          ))}
        </Card>
      ))}
      {sessionApprovals.map((rule) => (
        <Card className="approval" key={rule.id}>
          <div>
            <strong>{`Allowed for this session / ${rule.kind}`}</strong>
            <pre>{rule.title}</pre>
          </div>
          <Button type="button" disabled={busy} onClick={() => void answer(rule.id, "revoke")}>
            Stop allowing
          </Button>
        </Card>
      ))}
      {error && <ErrorNotice message={error} />}
    </section>
  );
}
