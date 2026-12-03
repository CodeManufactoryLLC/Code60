import { type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  type ApplicationClient,
  type McpTargetAddress,
  type McpTroubleshootingReport,
  mcpTroubleshootingReportSchema,
} from "../bridge/index.js";
import { copyText, randomId } from "./browser-platform.js";
import { Button } from "./carbon/button.js";
import { Modal } from "./modal.js";

export interface McpTroubleshootingActions {
  reviewReport(): void;
  verifyCleanup(): void;
}

export function McpTroubleshooting({
  api,
  target,
  active,
  actionsRef,
  onBusyChange,
}: {
  api: ApplicationClient;
  target: McpTargetAddress;
  active: boolean;
  actionsRef?: Ref<McpTroubleshootingActions>;
  onBusyChange?(busy: boolean): void;
}) {
  const [report, setReport] = useState<McpTroubleshootingReport>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [cleanup, setCleanup] = useState(false);
  const epoch = useRef(0);
  const key = JSON.stringify(target);
  const owner = useMemo(() => JSON.parse(key) as McpTargetAddress, [key]);
  const capturedOwner = useRef(owner);
  useEffect(() => {
    capturedOwner.current = owner;
    epoch.current++;
    setReport(undefined);
    setCleanup(false);
    setNotice("");
    setBusy(false);
    return () => {
      epoch.current++;
    };
  }, [owner]);
  useEffect(() => {
    if (!active) {
      setBusy(false);
      epoch.current++;
      setReport(undefined);
      setCleanup(false);
    }
  }, [active]);
  async function run(action: "report" | "verify-cleanup") {
    const token = epoch.current;
    setBusy(true);
    setNotice("");
    try {
      const result = await api.mcpRuntime(
        action === "report" ? { action, target } : { action, target, requestId: randomId() },
      );
      if (token !== epoch.current || capturedOwner.current !== owner) return;
      if (result.report) setReport(mcpTroubleshootingReportSchema.parse(result.report));
      if (action === "verify-cleanup") {
        setCleanup(false);
        setNotice(
          result.completed
            ? "Owned cleanup verified. No connections were started and no work was replayed."
            : "Could not verify cleanup. Keep the backend running and the evidence in place, and review the recovery runbook before trying again. Other tools still work. Reference: MCP_CLEANUP.",
        );
      }
    } catch {
      if (token === epoch.current)
        setNotice(
          "Could not reach this configuration's owner or the backend. Keep your draft and evidence, then reload. The rest of Code60 still works. Reference: MCP_TROUBLESHOOTING_UNAVAILABLE.",
        );
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useImperativeHandle(actionsRef, () => ({
    reviewReport() {
      if (busy || !active) return;
      void run("report");
    },
    verifyCleanup() {
      if (busy || !active) return;
      setCleanup(true);
    },
  }));
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {cleanup && (
        <Modal
          footer={
            <>
              <Button
                variant="secondary"
                type="button"
                disabled={busy}
                onClick={() => setCleanup(false)}
              >
                Cancel cleanup verification
              </Button>
              <Button
                variant="primary"
                type="button"
                disabled={busy}
                onClick={() => void run("verify-cleanup")}
              >
                Confirm cleanup verification
              </Button>
            </>
          }
          title="Verify owned MCP cleanup?"
          busy={busy}
          onClose={() => setCleanup(false)}
        >
          <p>
            Retry only cleanup handles retained by this backend for this configuration. Authority
            stays revoked. This does not reconnect, replay calls, delete locks or stop unrelated
            processes. Remote cleanup may still be unverifiable.
          </p>
        </Modal>
      )}
      {report && (
        <Modal
          footer={
            <>
              <Button variant="primary" type="button" onClick={() => setReport(undefined)}>
                Close report
              </Button>
            </>
          }
          title="Safe MCP troubleshooting report"
          busy={busy}
          onClose={() => setReport(undefined)}
        >
          <p>
            This optional report contains counts, fixed codes and observed states only.
            Configuration validity, approval, authentication and connection health are separate
            facts. Definition observations and captured session-instance counts are separate,
            including when the saved file is invalid. Review before copying; nothing is uploaded.
            Definitions, names, IDs, paths, endpoints, credential references, secrets and server
            output are excluded.
          </p>
          <pre>{JSON.stringify(report, null, 2)}</pre>
          <Button
            type="button"
            onClick={() => {
              const token = epoch.current;
              void copyText(JSON.stringify(report, null, 2)).then(
                () => {
                  if (token === epoch.current) setNotice("Safe report copied.");
                },
                () => {
                  if (token === epoch.current)
                    setNotice("Copy failed. Select the report text to copy it manually.");
                },
              );
            }}
          >
            Copy safe report
          </Button>
        </Modal>
      )}
    </>
  );
}
