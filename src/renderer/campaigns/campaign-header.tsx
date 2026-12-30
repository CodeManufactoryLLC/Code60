import type { Ref } from "react";
import type { AgentHandle } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { ContentPageHeader } from "../content-page-header.js";
import { CampaignChatIcon } from "./campaign-chat-icon.js";

/** Only conversation actions belong above the Work Owner chat. */
export function CampaignHeader({
  ownerKey,
  handle,
  briefing,
  timers,
  onCatchUp,
}: {
  ownerKey: string;
  handle?: AgentHandle | undefined;
  briefing: boolean;
  timers?: Ref<HTMLElement>;
  onCatchUp(): void;
}) {
  return (
    <div className="campaign-heading">
      <ContentPageHeader
        portal={undefined}
        ownerKey={ownerKey}
        title="Work Owner"
        titleIcon={<CampaignChatIcon handle={handle} owner />}
        actionBarItems={
          <>
            <Button className="small" disabled={briefing} onClick={onCatchUp}>
              Catch Me Up
            </Button>
            <span ref={timers} />
          </>
        }
      />
    </div>
  );
}
