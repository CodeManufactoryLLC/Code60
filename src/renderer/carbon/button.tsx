import { Button as CarbonButton } from "@carbon/react";
import type { ComponentProps } from "react";

/** Preserve native command/submit/ref semantics while Carbon owns the control. */
export function Button({
  variant,
  className = "",
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: "secondary" | "primary" | "neutral" | "quiet" }) {
  const names = new Set(className.split(/\s+/));
  const icon = names.has("icon-button");
  const quiet = variant === "quiet" || icon || names.has("ghost") || props.role === "tab";
  const destructive = names.has("destructive") || names.has("danger-text");
  const primary = variant === "primary" || names.has("primary") || names.has("splash-enter");
  // Without an explicit variant a text action is a link, not an outlined (tertiary) button.
  const link = !destructive && !primary && !quiet && variant !== "secondary";
  return (
    <CarbonButton
      type={type}
      size={icon || names.has("small") ? "sm" : "lg"}
      kind={
        destructive
          ? quiet
            ? "danger--ghost"
            : "danger"
          : primary
            ? "primary"
            : quiet || link
              ? "ghost"
              : "secondary"
      }
      className={`${className}${icon ? " carbon-icon-control" : ""}${link ? " carbon-link-button" : ""}`}
      {...props}
    />
  );
}
