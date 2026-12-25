import {
  type MouseEvent,
  memo,
  type ReactNode,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { type ApplicationClient, parseWebLink } from "../bridge/index.js";

type OpenLink = ApplicationClient["openWebLink"];
const plugins = [remarkGfm];

function ChatLink({
  href,
  children,
  openLink,
}: {
  href?: string | undefined;
  children?: ReactNode;
  openLink: OpenLink;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  let url: string | undefined;
  try {
    url = parseWebLink({ url: href }).url;
  } catch {
    // Unsafe schemes, local paths and malformed destinations remain non-clickable text.
  }
  if (!url) return <>{children}</>;
  const destination = url;
  async function activate(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (inFlight.current || (event.button !== 0 && event.button !== 1)) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      await openLink({ url: destination });
    } catch {
      setError("Could not open link. Activate it to try again.");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return (
    <span className="chat-markdown-link">
      <a
        href={url}
        title={url}
        aria-label={`${typeof children === "string" ? `${children}: ` : ""}${url} (opens browser after confirmation)`}
        aria-disabled={pending || undefined}
        onClick={(event) => void activate(event)}
        onAuxClick={(event) => void activate(event)}
        draggable={false}
      >
        {children}
      </a>
      {error && (
        <span className="chat-markdown-link-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

type RequestFrame = (callback: () => void) => unknown;

/**
 * Lets a streaming reply's text through at most once per animation frame. The first change after
 * a quiet frame shows at once; later changes in the same frame wait for the next one, which then
 * asks for a render if the newest text is not shown yet. Without frames, as when rendered on the
 * server, every text shows at once.
 */
export function frameThrottle(
  initial: string,
  requestFrame: RequestFrame | undefined,
  onFrame: () => void,
): { show(text: string): string } {
  let shown = initial;
  let latest = initial;
  let waiting = false;
  return {
    show(text) {
      latest = text;
      if (!requestFrame) shown = text;
      if (!requestFrame || text === shown || waiting) return shown;
      shown = text;
      waiting = true;
      requestFrame(() => {
        waiting = false;
        // The stream's last chunk always shows, one frame after it arrived at the latest.
        if (latest !== shown) onFrame();
      });
      return shown;
    },
  };
}

// Absent outside a browser, where the server renders each text once.
const browserFrame: RequestFrame | undefined = globalThis.requestAnimationFrame?.bind(globalThis);

/** Only agent replies use this renderer. Source text remains the transcript/Copy value. */
export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  openLink,
}: {
  text: string;
  openLink: OpenLink;
}) {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  // Parsing grows with the reply, so a long streamed reply is parsed once per frame, not per chunk.
  const [throttle] = useState(() => frameThrottle(text, browserFrame, redraw));
  const shown = throttle.show(text);
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => (
        <ChatLink key={href} href={href} openLink={openLink}>
          {children}
        </ChatLink>
      ),
      img: ({ alt }) => <span className="chat-markdown-image">{alt || "[Image omitted]"}</span>,
      table: ({ children }) => (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The horizontal scroll region must be keyboard accessible.
        <section className="chat-markdown-table" aria-label="Table" tabIndex={0}>
          <table>{children}</table>
        </section>
      ),
    }),
    [openLink],
  );
  return useMemo(
    () => (
      <div className="chat-markdown">
        <Markdown remarkPlugins={plugins} components={components}>
          {shown}
        </Markdown>
      </div>
    ),
    [shown, components],
  );
});
