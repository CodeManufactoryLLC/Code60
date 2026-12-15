import { type DevTelemetrySpan, devTelemetry } from "../platform/index.js";
import type { RunEvent } from "./record-schemas.js";

const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed", "cancelled"]);

interface OpenTool {
  span: DevTelemetrySpan;
  started: number;
  title: string;
}

/**
 * Contributor dev telemetry for one run (SEC-3.3): every run event in full, plus spans derived
 * from them for turns, tool calls and permission waits. Does nothing while telemetry is off.
 */
export class RunTelemetry {
  private turn: DevTelemetrySpan | undefined;
  private readonly tools = new Map<string, OpenTool>();

  constructor(
    private readonly runId: string,
    private readonly agent: string,
  ) {}

  observe(event: RunEvent): void {
    const telemetry = devTelemetry();
    if (!telemetry.enabled) return;
    const ctx = { runId: this.runId };
    telemetry.event("run.event", { ...event, agent: this.agent }, ctx);
    switch (event.type) {
      case "prompt":
        this.turn?.end({ superseded: true }, "cancelled");
        this.turn = telemetry.span(
          "run.turn",
          {
            turn: event.turn,
            agent: this.agent,
            promptChars: event.text.length,
            ...(event.origin ? { origin: event.origin } : {}),
          },
          ctx,
        );
        return;
      case "turnEnd": {
        // A turn that stopped at a limit is not a failure (REQ-4.2): it ends ok, and
        // runOutcome "limited" plus stopReason keep it distinguishable.
        const outcome =
          event.outcome === "failed" || event.stopReason === "refusal"
            ? "failed"
            : event.outcome === undefined ||
                event.outcome === "finished" ||
                event.outcome === "limited"
              ? "ok"
              : "cancelled";
        this.turn?.end({ stopReason: event.stopReason, runOutcome: event.outcome }, outcome);
        this.turn = undefined;
        for (const tool of this.tools.values())
          tool.span.end({ status: "unfinished" }, "cancelled");
        this.tools.clear();
        return;
      }
      case "toolCall": {
        let tool = this.tools.get(event.toolCallId);
        if (!tool) {
          tool = {
            span: telemetry.span(
              "run.tool_call",
              {
                toolCallId: event.toolCallId,
                title: event.title,
                toolKind: event.kind,
                ...(event.mcp?.server ? { mcpServer: event.mcp.server } : {}),
              },
              ctx,
            ),
            started: performance.now(),
            title: event.title,
          };
          this.tools.set(event.toolCallId, tool);
        }
        if (TERMINAL_TOOL_STATUSES.has(event.status)) {
          tool.span.end(
            { status: event.status, title: event.title },
            event.status === "completed"
              ? "ok"
              : event.status === "failed"
                ? "failed"
                : "cancelled",
          );
          this.tools.delete(event.toolCallId);
        }
        return;
      }
      case "permission": {
        const tool = this.tools.get(event.toolCallId);
        telemetry.record({
          kind: "span",
          name: "run.permission_wait",
          ...(tool ? { durMs: performance.now() - tool.started } : {}),
          outcome: event.decision === "allowed" ? "ok" : "cancelled",
          attrs: {
            toolCallId: event.toolCallId,
            title: event.title,
            decision: event.decision,
            by: event.by,
          },
          ctx,
        });
        return;
      }
      default:
        return;
    }
  }
}
