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
        setNotice(result.completed ? "Cleanup verified." : "Could not verify cleanup.");
      }
    } catch {
      if (token === epoch.current)
        setNotice(
          "Could not reach this configuration's owner or the backend. Reload and try again.",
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
          {null}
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
