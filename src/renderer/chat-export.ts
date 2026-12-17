import type { Block } from "./transcript.js";

/** The blocks a saved transcript keeps: what the person asked and what the agent said back. */
function conversation(blocks: readonly Block[]) {
  return blocks.filter(
    (block) => (block.type === "prompt" || block.type === "message") && block.text.trim() !== "",
  );
}

/** Whether the chat has anything to export yet. */
export function hasTranscript(blocks: readonly Block[]): boolean {
  return conversation(blocks).length > 0;
}

/** The chat as Markdown: its title, then each message under who said it. */
export function chatTranscriptMarkdown(title: string, blocks: readonly Block[], exported: Date) {
  const sections = conversation(blocks).map((block) => {
    const speaker =
      block.type === "message" ? "Agent" : block.automatic ? "Code60 (automatic)" : "You";
    return `## ${speaker}\n\n${block.text.trim()}`;
  });
  return `# ${title}\n\nExported ${exported.toISOString().slice(0, 10)}\n\n${sections.join("\n\n")}\n`;
}

/** A file name for the chat: its title in lowercase words, then the date. */
export function chatTranscriptFilename(title: string, exported: Date) {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return `${words || "chat"}-${exported.toISOString().slice(0, 10)}.md`;
}
