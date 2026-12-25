import {
  OverflowMenu,
  OverflowMenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import type { ApplicationClient, ScheduleOwner, ScheduleSummary } from "../bridge/index.js";
import { scheduleDetail, scheduleStatus } from "./chat-schedule-list.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import type { ToastTone } from "./overlays.js";
import { PageTitle } from "./page-title.js";
import { RefreshAction } from "./refresh-action.js";
import { useDocumentVisible } from "./use-document-visible.js";

/** A background job as the scheduler lists it. */
interface JobRow {
  id: string;
  revision: number;
  name: string;
  enabled: boolean;
  nextRunAt: string | null;
  running?: boolean;
}

/** Who owns a conversation schedule, in words. */
export function ownerLabel(owner: ScheduleOwner, assistants: ReadonlyMap<string, string>): string {
  if (owner.kind === "relay") return "Relay";
  if (owner.kind === "assistant") return assistants.get(owner.id) ?? "Custom Assistant";
  return "Project chat";
}

/** What a schedule is, in one word. */
export function scheduleKind(schedule: Pick<ScheduleSummary, "goal" | "when">): string {
  if (schedule.goal) return "Goal";
  return schedule.when.startsWith("once") ? "Reminder" : "Recurring";
}

/**
 * Every timed thing in Code60 in one place: what conversations scheduled for
 * themselves (reminders, recurring duties and goals), then the background jobs. A person can run,
 * pause, resume or end any schedule; the conversation that set it is told before its next message.
 */
export function SchedulesPage({
  api,
  active,
  assistants = new Map(),
  onNotify,
}: {
  api: Pick<ApplicationClient, "automation" | "onAutomationChanged">;
  active: boolean;
  /** Custom Assistants' names by id, so their schedules show whose they are. */
  assistants?: ReadonlyMap<string, string>;
  onNotify?(message: string, tone?: ToastTone): void;
}) {
  const visible = useDocumentVisible() && active;
  const [schedules, setSchedules] = useState<ScheduleSummary[] | null>(null);
  // Null until the first read, like schedules, so neither table claims to be empty early.
  const [jobs, setJobs] = useState<JobRow[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [conversation, background] = await Promise.all([
        api.automation({ action: "schedules" }) as Promise<ScheduleSummary[]>,
        api.automation({ action: "list" }) as Promise<JobRow[]>,
      ]);
      setSchedules(conversation);
      setJobs(background);
      setError("");
      setLastCheckedAt(Date.now());
    } catch (cause) {
      setError(errorMessage(cause, "Could not load schedules."));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!visible) return;
    void load();
    return api.onAutomationChanged(() => void load());
  }, [api, load, visible]);

  const act = async (
    request: Parameters<typeof api.automation>[0],
    done: string,
  ): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api.automation(request);
      // A person who cancels the confirmation changed nothing.
      if (result !== null || request.action !== "scheduleEnd") onNotify?.(done, "success");
      await load();
    } catch (cause) {
      onNotify?.(errorMessage(cause, "Could not change the schedule."), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="schedules-page" aria-label="Schedules">
      <header className="table-controls">
        <PageTitle
          page="schedules"
          className="table-title"
          actionBarItems={
            <RefreshAction
              lastCheckedAt={lastCheckedAt}
              busy={loading}
              disabled={busy}
              onRefresh={() => void load()}
            />
          }
        />
      </header>
      {error && <ErrorNotice title="Could not load schedules." message={error} />}
      <TableContainer title="Conversations" description="Set by Relay, assistants and chats.">
        <Table size="md" aria-label="Conversation schedules">
          <TableHead>
            <TableRow>
              <TableHeader>Name</TableHeader>
              <TableHeader>Owner</TableHeader>
              <TableHeader>Kind</TableHeader>
              <TableHeader>Runs</TableHeader>
              <TableHeader>Status</TableHeader>
              <TableHeader>
                <span className="cds--visually-hidden">Actions</span>
              </TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {schedules?.length === 0 && (
              <TableRow>
                <TableCell colSpan={6}>No conversation has a schedule.</TableCell>
              </TableRow>
            )}
            {schedules?.map((schedule) => (
              <TableRow key={schedule.scheduleId}>
                <TableCell title={scheduleDetail(schedule)}>{schedule.name}</TableCell>
                <TableCell>{ownerLabel(schedule.owner, assistants)}</TableCell>
                <TableCell>{scheduleKind(schedule)}</TableCell>
                <TableCell>{schedule.when}</TableCell>
                <TableCell>{scheduleStatus(schedule)}</TableCell>
                <TableCell className="cds--table-column-menu">
                  <OverflowMenu
                    id={`schedule-actions-${schedule.scheduleId}`}
                    aria-label={`Actions for ${schedule.name}`}
                    iconDescription={`Actions for ${schedule.name}`}
                    flipped
                    size="sm"
                    disabled={busy}
                  >
                    <OverflowMenuItem
                      itemText="Run Now"
                      onClick={() =>
                        void act(
                          { action: "scheduleRunNow", id: schedule.scheduleId },
                          "The run starts at the conversation's next free turn.",
                        )
                      }
                    />
                    <OverflowMenuItem
                      itemText={schedule.paused ? "Resume" : "Pause"}
                      onClick={() =>
                        void act(
                          {
                            action: "scheduleSetEnabled",
                            id: schedule.scheduleId,
                            enabled: schedule.paused,
                          },
                          schedule.paused ? "Schedule resumed." : "Schedule paused.",
                        )
                      }
                    />
                    <OverflowMenuItem
                      itemText="End"
                      isDelete
                      hasDivider
                      onClick={() =>
                        void act(
                          { action: "scheduleEnd", id: schedule.scheduleId },
                          "Schedule ended.",
                        )
                      }
                    />
                  </OverflowMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <TableContainer title="Background Jobs" description="Prompts that run alone.">
        <Table size="md" aria-label="Background jobs">
          <TableHead>
            <TableRow>
              <TableHeader>Name</TableHeader>
              <TableHeader>Next Run</TableHeader>
              <TableHeader>Status</TableHeader>
              <TableHeader>
                <span className="cds--visually-hidden">Actions</span>
              </TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {jobs?.length === 0 && (
              <TableRow>
                <TableCell colSpan={4}>No background jobs.</TableCell>
              </TableRow>
            )}
            {jobs?.map((job) => (
              <TableRow key={job.id}>
                <TableCell>{job.name}</TableCell>
                <TableCell>{job.nextRunAt ? formatDateTime(job.nextRunAt) : "None"}</TableCell>
                <TableCell>{job.running ? "Running" : job.enabled ? "On" : "Paused"}</TableCell>
                <TableCell className="cds--table-column-menu">
                  <OverflowMenu
                    id={`job-actions-${job.id}`}
                    aria-label={`Actions for ${job.name}`}
                    iconDescription={`Actions for ${job.name}`}
                    flipped
                    size="sm"
                    disabled={busy}
                  >
                    <OverflowMenuItem
                      itemText="Run Now"
                      disabled={!!job.running}
                      onClick={() => void act({ action: "runNow", id: job.id }, "Job started.")}
                    />
                    <OverflowMenuItem
                      itemText={job.enabled ? "Pause" : "Resume"}
                      onClick={() =>
                        void act(
                          {
                            action: "setEnabled",
                            id: job.id,
                            revision: job.revision,
                            enabled: !job.enabled,
                          },
                          job.enabled ? "Job paused." : "Job resumed.",
                        )
                      }
                    />
                    <OverflowMenuItem
                      itemText="End"
                      isDelete
                      hasDivider
                      onClick={() =>
                        void act(
                          { action: "delete", id: job.id, revision: job.revision },
                          "Job ended.",
                        )
                      }
                    />
                  </OverflowMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </section>
  );
}
