import { Tag } from "@carbon/react";
import { tagColor } from "./project-tasks-model.js";

/** A task's tags as colored Carbon tags; nothing when it has none. */
export function TaskTags({ tags, className }: { tags: readonly string[]; className: string }) {
  if (!tags.length) return null;
  return (
    <ul className={className} aria-label="Tags">
      {tags.map((tag) => (
        <li key={tag}>
          <Tag size="sm" type={tagColor(tag)} title={tag}>
            {tag}
          </Tag>
        </li>
      ))}
    </ul>
  );
}
