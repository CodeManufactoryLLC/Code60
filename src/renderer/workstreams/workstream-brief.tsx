import { Accordion, AccordionItem } from "@carbon/react";
import type { WorkstreamSummary } from "../../bridge/index.js";
import { ActivityLoading } from "../carbon/activity-loading.js";
import { ChatMarkdown } from "../chat-markdown.js";

const briefDate = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** The Work Owner's last brief with its date, above its chat (REQ-2.2, REQ-6.4). */
export function WorkstreamBrief({
  brief,
  briefing,
  open,
  onToggle,
  openLink,
}: Pick<WorkstreamSummary, "brief" | "briefing"> & {
  open: boolean;
  onToggle(open: boolean): void;
  openLink(link: { url: string }): Promise<boolean>;
}) {
  if (!brief && !briefing) return null;
  return (
    <section className="workstream-brief" aria-label="Brief">
      {briefing && (
        <p className="workstream-brief-writing" role="status">
          {briefing === "writing" && <ActivityLoading />}
          {briefing === "writing"
            ? "Writing a brief"
            : "The brief starts when the Work Owner finishes its current turn"}
        </p>
      )}
      {brief && (
        <Accordion align="start" size="sm">
          <AccordionItem
            title={`Brief from ${briefDate(brief.at)}`}
            open={open}
            onHeadingClick={({ isOpen }) => onToggle(isOpen)}
          >
            <ChatMarkdown text={brief.text} openLink={openLink} />
          </AccordionItem>
        </Accordion>
      )}
    </section>
  );
}
