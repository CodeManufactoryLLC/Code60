import { handleIconUrl, type OrigamiHandle } from "../handle-icon.js";
import { Icon } from "../icons.js";

/** Campaign Home can show a Work Owner before its first conversation exists. */
export function CampaignChatIcon({
  handle,
  owner,
}: {
  handle?: OrigamiHandle | undefined;
  owner?: boolean | undefined;
}) {
  const url = handle && handleIconUrl(handle);
  if (!url) return owner ? <Icon name="chat" className="campaign-row-icon" /> : null;
  return (
    <img
      className="campaign-row-icon"
      src={url}
      alt=""
      width={16}
      height={16}
      draggable={false}
      data-tooltip={handle?.name}
    />
  );
}
