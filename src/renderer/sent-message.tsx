import { createContext, useContext, useState } from "react";
import { type Actor, type AgentMessage, actorLabel, type MessagePart } from "../bridge/index.js";

/** Reads a delivered prompt by the hash its envelope names; absent where nothing can read it. */
export const DeliveredTextContext = createContext<
  ((sha256: string) => Promise<string | null>) | undefined
>(undefined);

const PART_NAMES: Record<MessagePart["kind"], string> = {
  contract: "Operating rules",
  rules: "Your global rules",
  memory: "Recalled memory",
  notice: "Code60 notice",
  instruction: "The message",
  data: "Data",
  quoted: "Quoted text",
};

/** A part's name; a campaign's rules are named apart from the global ones. */
export const partName = (part: Pick<MessagePart, "kind" | "promptId">): string =>
  part.promptId === "context.campaign-rules" ? "Your campaign rules" : PART_NAMES[part.kind];

const whose = (actor: Actor): string => (actor.kind === "person" ? "you" : actorLabel(actor));

/** Who sent a prompt, in one line: "Relay, for you" or "Code60 (supervisor)". */
export function senderLine(message: AgentMessage): string {
  const from = actorLabel(message.from);
  return message.onBehalfOf && message.from.kind !== "person"
    ? `${from}, for ${whose(message.onBehalfOf)}`
    : from;
}

const count = (chars: number) => `${chars.toLocaleString()} character${chars === 1 ? "" : "s"}`;

/**
 * What Code60 delivered to the agent for one prompt: who sent it, the parts it was built from
 * and, on request, the exact text. The text is read only when asked for, since it repeats the
 * operating rules on every turn.
 */
export function SentMessage({ message }: { message: AgentMessage }) {
  const read = useContext(DeliveredTextContext);
  const [text, setText] = useState<string>();
  const [state, setState] = useState<"idle" | "reading" | "missing">("idle");
  const show = async () => {
    if (!read) return;
    setState("reading");
    try {
      const delivered = await read(message.delivered.sha256);
      if (delivered === null) setState("missing");
      else {
        setText(delivered);
        setState("idle");
      }
    } catch {
      setState("missing");
    }
  };
  return (
    // A person's own prompt keeps this line out of sight until the row is hovered or focused, as
    // its Copy row is; a prompt someone else sent shows whose it is at once.
    <details className="sent-message" data-own={message.from.kind === "person" ? "" : undefined}>
      <summary>Sent by {senderLine(message)}</summary>
      <p className="sent-message-total">
        Code60 delivered {count(message.delivered.chars)} to the agent, in these parts:
      </p>
      <ol className="sent-message-parts">
        {message.parts.map((part, index) => (
          // Parts have no identity of their own; their order in the prompt is fixed.
          // biome-ignore lint/suspicious/noArrayIndexKey: a sealed envelope's parts never reorder
          <li key={index}>
            <span className="sent-message-part">{partName(part)}</span>
            <span className="sent-message-meta">
              {`written by ${whose(part.author)}, ${
                part.authority === "may-instruct" ? "may instruct" : "information only"
              }, ${count(part.chars)}`}
              {part.promptId ? `, ${part.promptId}` : ""}
              {part.edited ? ", edited from the built-in text" : ""}
            </span>
          </li>
        ))}
      </ol>
      {text === undefined ? (
        read && (
          <button
            type="button"
            className="link-button sent-message-show"
            onClick={() => void show()}
            disabled={state === "reading"}
          >
            {state === "reading" ? "Reading the text" : "Show the full text"}
          </button>
        )
      ) : (
        <pre className="sent-message-text">{text}</pre>
      )}
      {state === "missing" && (
        <p className="sent-message-missing" role="status">
          The delivered text is no longer on this computer.
        </p>
      )}
    </details>
  );
}
