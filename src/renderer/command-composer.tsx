import {
  availableCommands,
  type Command,
  decisionAnswerSummary,
  expandCommand,
  leadingCommand,
} from "../bridge/index.js";

/** Carbon inserts the canonical command token, leaving subsequent arguments editable. */
export function commandSuggestions(commands: readonly Command[]) {
  return availableCommands(commands).map(({ id, name, title }) => ({
    id,
    label: name,
    value: `$${name}`,
    description: title,
  }));
}

export function invokedCommand(commands: readonly Command[], text: string) {
  const name = leadingCommand(text);
  return availableCommands(commands).find((entry) => entry.name === name);
}

/**
 * The text Code60 sends in place of a message that starts with a saved command, so the person
 * can read it before they send. Undefined when the message invokes no command.
 */
export function commandExpansion(commands: readonly Command[], text: string): string | undefined {
  const command = invokedCommand(commands, text);
  return command ? expandCommand(command, text) : undefined;
}

/** Above the message box: what a `$command` stands for, shown before it is sent. */
export function CommandPreview({ text, commands }: { text: string; commands: readonly Command[] }) {
  const command = invokedCommand(commands, text);
  if (!command) return null;
  return (
    <details className="command-preview">
      <summary>
        Code60 sends the text of ${command.name} ({command.title}) in place of the command
      </summary>
      <pre>{expandCommand(command, text)}</pre>
    </details>
  );
}

/**
 * An answer the person gave on a card: Code60 wrote the text the agent got, so the transcript
 * says so and shows what was chosen, without the frame that is there for the agent.
 */
export function CardAnswerMessage({ text }: { text: string }) {
  const answer = decisionAnswerSummary(text);
  if (!answer) return text;
  return (
    <div className="card-answer">
      <p className="card-answer-mark">Answered on a card. Code60 sent this for you.</p>
      <p className="card-answer-subject">{answer.subject}</p>
      {answer.lines.map((line, index) => (
        // The lines of one sent answer never reorder.
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed text, split by line
        <p key={index}>{line}</p>
      ))}
    </div>
  );
}

export function CommandMessage({ text, commands }: { text: string; commands: readonly Command[] }) {
  if (decisionAnswerSummary(text)) return <CardAnswerMessage text={text} />;
  if (!invokedCommand(commands, text)) return text;
  const token = /^\$\S+/.exec(text)?.[0] ?? "";
  return (
    <>
      <mark className="command-label">{token}</mark>
      {text.slice(token.length)}
    </>
  );
}
