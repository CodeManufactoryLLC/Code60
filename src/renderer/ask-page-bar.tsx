import type { ChatPage } from "../bridge/index.js";
import type { AskPage } from "./ask-store.js";
import { Button } from "./carbon/button.js";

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
 * Above the composer in the Ask drawer: what the person is looking at, which goes with each
 * message, and the steps only they may take there, such as Approve or Add to Factory queue.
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
    <div className="ask-page" role="group" aria-label="Page">
      {included ? (
        <ul className="chat-attachments">
          <li>
            {page.label}
            <Button
              variant="quiet"
              type="button"
              className="small"
              disabled={disabled}
              aria-label={`Remove ${page.label}`}
              onClick={onRemove}
            >
              Remove
            </Button>
          </li>
        </ul>
      ) : (
        <Button variant="quiet" type="button" className="small" onClick={onInclude}>
          Add {page.label}
        </Button>
      )}
      {page.actions.length > 0 && (
        <div className="ask-page-actions">
          {page.actions.map((action) => (
            <Button
              key={action.id}
              variant="secondary"
              type="button"
              className="small"
              disabled={action.disabled}
              title={action.reason}
              onClick={() => action.run()}
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
