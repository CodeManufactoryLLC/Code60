import { Add } from "@carbon/icons-react";
import { DismissibleTag, OperationalTag } from "@carbon/react";
import type { ChatPage } from "../bridge/index.js";
import type { AskPage } from "./ask-store.js";

/**
 * The page a message carries: the shown page, unless the person removed it from this chat's next
 * messages. A removed page comes back when the person opens another page.
 */
export function sentPage(page: AskPage | undefined, removed: string | undefined) {
  if (!page) return undefined;
  const key = JSON.stringify(page.page);
  return key === removed ? undefined : { page: page.page as ChatPage, key };
}

/**
 * A tag above the composer in the Ask drawer: the page the person is looking at, which goes with
 * each message. Its close button leaves it out; once left out, the same tag adds it back.
 */
export function AskPageBar({
  page,
  included,
  disabled,
  onRemove,
  onInclude,
}: {
  page: AskPage;
  included: boolean;
  disabled: boolean;
  onRemove(): void;
  onInclude(): void;
}) {
  return (
    <ul className="composer-tags" aria-label="Page">
      <li>
        {included ? (
          <DismissibleTag
            size="sm"
            type="gray"
            text={page.label}
            title={`Remove ${page.label}`}
            dismissTooltipLabel={`Remove ${page.label}`}
            disabled={disabled}
            onClose={onRemove}
          />
        ) : (
          <OperationalTag
            size="sm"
            type="gray"
            className="composer-tag-add"
            text={`Add ${page.label}`}
            renderIcon={Add}
            onClick={onInclude}
          />
        )}
      </li>
    </ul>
  );
}
