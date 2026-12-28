import { Accordion, AccordionItem } from "@carbon/react";
import type { CampaignSummary } from "../../bridge/index.js";
import { spotlightAttributes } from "../agent-activity.js";
import { ChatMarkdown } from "../chat-markdown.js";

const briefDate = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** The Work Owner's last brief with its date, above its chat (REQ-2.2, REQ-6.4). */
export function CampaignBrief({
  brief,
  briefing,
  open,
  onToggle,
  openLink,
}: Pick<CampaignSummary, "brief" | "briefing"> & {
  open: boolean;
  onToggle(open: boolean): void;
  openLink(link: { url: string }): Promise<boolean>;
}) {
  if (!brief && !briefing) return null;
  return (
    <section className="campaign-brief" aria-label="Brief">
      {briefing && (
        <p className="campaign-brief-writing" role="status">
          {briefing === "writing" ? (
            <span {...spotlightAttributes("own")}>Writing a brief</span>
          ) : (
            "The brief starts when the Work Owner finishes its current turn"
          )}
        </p>
      )}
      {brief && (
        <Accordion size="sm">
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
