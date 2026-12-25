import { type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type {
  ApplicationClient,
  McpRecoveryRequest,
  McpRecoveryResponse,
  McpRecoveryReview,
  McpTargetAddress,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button } from "./carbon/button.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";

export interface McpRecoveryActions {
  open(): void;
}

/** Reviewing recovery never grants connector authority. */
export function McpRecoveryPanel({
  api,
  target,
  active,
  onChanged,
  actionsRef,
  onBusyChange,
}: {
  api: ApplicationClient;
  target: McpTargetAddress;
  active: boolean;
  onChanged(): void;
  actionsRef?: Ref<McpRecoveryActions>;
  onBusyChange?(busy: boolean): void;
}) {
  const [opened, setOpened] = useState(false);
  const [pending, setPending] = useState<McpRecoveryResponse["pending"]>();
  const [review, setReview] = useState<McpRecoveryReview>();
  const [decision, setDecision] = useState<"complete" | "rollback">();
  const [retry, setRetry] = useState<McpRecoveryRequest>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const epoch = useRef(0);
  const pendingAction = useRef(false);
  const key = JSON.stringify(target);
  const owner = useMemo(() => JSON.parse(key) as McpTargetAddress, [key]);
  const capturedOwner = useRef(owner);
  useEffect(() => {
    capturedOwner.current = owner;
    epoch.current++;
    // The action in flight belongs to the old owner and its finally no longer clears busy
    // or the in-flight guard, so the new owner starts free.
    pendingAction.current = false;
    setBusy(false);
    setOpened(false);
    setReview(undefined);
    setPending(undefined);
    setDecision(undefined);
    setRetry(undefined);
    setNotice("");
    return () => {
      epoch.current++;
    };
  }, [owner]);
  useEffect(() => {
    if (!active) {
      pendingAction.current = false;
      setBusy(false);
      setOpened(false);
      epoch.current++;
    }
  }, [active]);
  const act = async (request: McpRecoveryRequest) => {
    if (pendingAction.current) return;
    pendingAction.current = true;
    setBusy(true);
    const token = epoch.current;
    setNotice("");
    try {
      const value = await api.mcpRecovery(request);
      if (token !== epoch.current || capturedOwner.current !== owner) return;
      if (value.pending) {
        setPending(value.pending);
        setReview(undefined);
        setDecision(undefined);
      }
      if (value.review) {
        setReview(value.review);
        setDecision(undefined);
      }
      if (value.result) {
        setNotice(
          value.result.status === "recovery-required"
            ? "Could not confirm the recovery. Review again."
            : "Recovery verified.",
        );
        setReview(undefined);
        setDecision(undefined);
        setPending(undefined);
        onChanged();
      }
      setRetry(undefined);
    } catch {
      if (token !== epoch.current || capturedOwner.current !== owner) return;
      setNotice("Could not recover. Reopen the affected projects and review again.");
      if (request.action === "recover") {
        setRetry(request);
        setDecision(undefined);
        setReview(undefined);
      }
    } finally {
      // A superseded action leaves the guard to whichever action now owns it.
      if (token === epoch.current) {
        pendingAction.current = false;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useImperativeHandle(actionsRef, () => ({
    open() {
      if (busy || !active) return;
      setOpened(true);
      void act({ action: "list", target });
    },
  }));
  return (
    <>
      {opened && (
        <Modal
          footer={
            <>
              {decision && review ? (
                <>
                  <Button
                    variant="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => setDecision(undefined)}
                  >
                    Cancel recovery
                  </Button>
                  <Button
                    className="destructive"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act({
                        action: "recover",
                        direction: decision,
                        transactionId: review.transactionId,
                        reviewRevision: review.reviewRevision,
                        targets: review.targets.map(({ target, expectedRevision }) => ({
                          target,
                          expectedRevision,
                        })),
                        requestId: randomId(),
                      })
                    }
                  >
                    Confirm {decision === "complete" ? "complete" : "roll back"}
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  type="button"
                  disabled={busy}
                  onClick={() => setOpened(false)}
                >
                  Close recovery
                </Button>
              )}
            </>
          }
          initialFocus={decision ? ".cds--btn--secondary" : undefined}
          title="MCP configuration recovery"
          busy={busy}
          onClose={() => setOpened(false)}
        >
          {notice && <p role="status">{notice}</p>}
          {pending?.length === 0 && <p>No pending configuration transactions.</p>}
          {pending?.map((entry) => (
            <div key={entry.transactionId}>
              <p>
                Transaction {entry.transactionId}
                {!entry.available &&
                  ": An affected project was forgotten or its folder moved. Add it again to review. Evidence is retained."}
              </p>
              <Button
                type="button"
                disabled={busy || !entry.available}
                onClick={() =>
                  void act({ action: "review", target, transactionId: entry.transactionId })
                }
              >
                Review transaction
              </Button>
            </div>
          ))}
          {review && (
            <>
              <p>Recorded operation: {review.kind}.</p>
              {review.targets.map((entry) => (
                <div key={entry.target.targetId}>
                  <p>
                    {entry.label}:{" "}
                    {entry.writes ? "Configuration write" : "Unchanged inheritance guard"}. Current
                    state: {entry.state}.
                  </p>
                  {entry.changedServerIds.length > 0 && (
                    <p>Changed server IDs: {entry.changedServerIds.join(", ")}.</p>
                  )}
                  <p>
                    Before:{" "}
                    {!entry.before.exists
                      ? "File absent"
                      : !entry.before.valid
                        ? "Malformed file (rollback restores its exact original bytes)"
                        : `${entry.before.servers} definitions`}
                    . After:{" "}
                    {!entry.after.exists ? "File absent" : `${entry.after.servers} definitions`}.
                  </p>
                </div>
              ))}
              {!review.allowed && (
                <ErrorNotice message="Could not recover: a newer edit differs from both recorded states." />
              )}
              {review.targets.some((t) => t.target.scope === "user") && (
                <p>This changes User configuration, which other projects inherit.</p>
              )}
              <Button
                type="button"
                disabled={busy || !review.allowed}
                onClick={() => setDecision("complete")}
              >
                Complete transaction
              </Button>
              <Button
                type="button"
                disabled={busy || !review.allowed}
                onClick={() => setDecision("rollback")}
              >
                Roll back transaction
              </Button>
              {decision && (
                <fieldset aria-label="Confirm recovery">
                  <p>
                    {decision === "complete"
                      ? "Publish the recorded final configuration states?"
                      : "Restore the recorded original configuration states?"}
                  </p>
                </fieldset>
              )}
            </>
          )}
          {retry && (
            <Button type="button" disabled={busy} onClick={() => void act(retry)}>
              Check same recovery request
            </Button>
          )}
          <Button
            type="button"
            disabled={busy}
            onClick={() => void act({ action: "list", target })}
          >
            Refresh recovery evidence
          </Button>
        </Modal>
      )}
    </>
  );
}
