import { type ChangeEvent, useRef } from "react";
import { Button } from "./carbon/button.js";
import { Icon } from "./icons.js";

/** Hands the picked files on and clears the input so picking the same file again still fires. */
export function pickedFiles(
  event: Pick<ChangeEvent<HTMLInputElement>, "currentTarget">,
  onFiles: (files: File[]) => void,
) {
  const input = event.currentTarget;
  const files = [...(input.files ?? [])];
  input.value = "";
  if (files.length) onFiles(files);
}

/** Opens the system file picker. Closing it without a choice fires no change and keeps the draft. */
export function AttachButton({
  disabled,
  onFiles,
}: {
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const tip = "Attach text or code files";
  return (
    <>
      <Button
        type="button"
        variant="quiet"
        className="mode-trigger chat-attach-button"
        aria-label="Attach files"
        data-tooltip={tip}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Icon name="attachment" />
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        onChange={(event) => pickedFiles(event, onFiles)}
      />
    </>
  );
}
