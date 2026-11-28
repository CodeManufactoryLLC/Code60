import { Tile } from "@carbon/react";
import type { ReactNode } from "react";

export interface EntityMetadataField {
  label: string;
  value: ReactNode;
  /** Optional tooltip/full text for truncated values such as file paths. */
  title?: string | undefined;
  /** Render the field value with Carbon monospace code styling. */
  mono?: boolean | undefined;
  /** Semantic emphasis tone for state values. */
  tone?: "default" | "accent" | "danger" | undefined;
}

/**
 * Carbon Tile-backed card presenting entity attributes as clearly labeled
 * key-value pairs instead of tag pills (UX-4.1.4).
 */
export function EntityMetadataCard({
  fields,
  label,
  compact = false,
  className,
}: {
  fields: readonly (EntityMetadataField | false | null | undefined)[];
  label: string;
  compact?: boolean;
  className?: string | undefined;
}) {
  const visible = fields.filter((field): field is EntityMetadataField => Boolean(field));
  if (visible.length === 0) return null;
  const classes = [
    "entity-metadata-card",
    compact ? "entity-metadata-card--compact" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Tile className={classes}>
      <dl className="entity-metadata-grid" aria-label={label}>
        {visible.map((field) => (
          <div key={field.label} className="entity-metadata-field">
            <dt className="entity-metadata-label">{field.label}</dt>
            <dd
              className={
                field.mono
                  ? "entity-metadata-value entity-metadata-value--mono"
                  : "entity-metadata-value"
              }
              data-tone={field.tone && field.tone !== "default" ? field.tone : undefined}
              title={field.title}
            >
              {field.value}
            </dd>
          </div>
        ))}
      </dl>
    </Tile>
  );
}
