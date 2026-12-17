import { Button } from "./carbon/button.js";
import { chatTranscriptFilename, chatTranscriptMarkdown, hasTranscript } from "./chat-export.js";
import { triggerDownload } from "./download-file.js";
import { Icon } from "./icons.js";
import type { Block } from "./transcript.js";

/** Saves the chat so far as a Markdown file. Disabled until someone has said something. */
export function ExportChatButton({ title, blocks }: { title: string; blocks: readonly Block[] }) {
  return (
    <Button
      type="button"
      variant="quiet"
      className="mode-trigger chat-export-button"
      aria-label="Export transcript"
      data-tooltip="Export transcript"
      disabled={!hasTranscript(blocks)}
      onClick={() => {
        const now = new Date();
        triggerDownload(
          chatTranscriptFilename(title, now),
          "text/markdown",
          chatTranscriptMarkdown(title, blocks, now),
        );
      }}
    >
      <Icon name="download" />
    </Button>
  );
}
