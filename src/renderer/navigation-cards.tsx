import { Button } from "./carbon/button.js";
import { Icon, type IconName } from "./icons.js";
import type { NavigationIconName } from "./navigation-icons.js";

interface NavigationCard {
  id: string;
  label: string;
  icon?: NavigationIconName | undefined;
  /** A Carbon icon drawn left of the label when the page supplies no artwork of its own. */
  carbonIcon?: IconName | undefined;
  available: boolean;
  reason?: string;
  title?: string | undefined;
}

export interface NavigationCardAction {
  label: string;
  ariaLabel?: string;
  title?: string | undefined;
  disabled?: boolean;
  onClick(): void;
}

/** Destination rows keep open/actions as siblings, never nested interactive tiles. */
export function NavigationCards<Card extends NavigationCard>({
  cards,
  create,
  onOpen,
  renderActions,
  renderArtwork,
  intro,
  children,
  pending = false,
}: {
  cards: readonly Card[];
  create?: NavigationCardAction | undefined;
  onOpen(card: Card): void;
  renderActions?(card: Card): import("react").ReactNode;
  renderArtwork?(card: Card): import("react").ReactNode;
  intro?: import("react").ReactNode;
  children?: import("react").ReactNode;
  pending?: boolean;
}) {
  return (
    <div className="home-content">
      {intro}
      {create && (
        <div className="navigation-create">
          <Button
            variant="primary"
            aria-label={create.ariaLabel ?? create.label}
            disabled={pending || create.disabled}
            title={pending ? "Busy" : create.title}
            onClick={create.onClick}
          >
            {create.label}
            <Icon name="add" />
          </Button>
        </div>
      )}
      <ul className="navigation-list">
        {cards.map((card) => (
          <li key={card.id} className="navigation-list-row">
            <Button
              variant="quiet"
              className="navigation-destination"
              data-feature={card.id}
              // Each destination opens as a tab: a modified or middle click opens a new one.
              data-page-tab-choice=""
              aria-label={`Open ${card.label}`}
              disabled={!card.available || pending}
              title={
                pending ? "Busy" : !card.available ? (card.reason ?? "No database") : card.title
              }
              onClick={() => onOpen(card)}
            >
              {renderArtwork ? (
                <span className="navigation-destination-icon" aria-hidden="true">
                  {renderArtwork(card)}
                </span>
              ) : (
                card.carbonIcon && (
                  <span className="navigation-destination-icon" aria-hidden="true">
                    <Icon name={card.carbonIcon} />
                  </span>
                )
              )}
              <span>{card.label}</span>
              <Icon name="arrow--right" />
            </Button>
            {renderActions && <div className="navigation-row-actions">{renderActions(card)}</div>}
          </li>
        ))}
      </ul>
      {children}
    </div>
  );
}
