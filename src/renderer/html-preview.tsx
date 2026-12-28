import { Launch, Renew } from "@carbon/icons-react";
import { ContentSwitcher, Switch } from "@carbon/react";
import { type ReactNode, useEffect, useState } from "react";
import { Button as AppButton } from "./carbon/button.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";

type PageAddress = Pick<Location, "protocol" | "hostname" | "port">;

/**
 * Whether this page can show previews: their `<id>.localhost` origins reach only the computer
 * Code60 runs on, so a page on another device shows source alone.
 */
export function previewsHtml(page: PageAddress | undefined = globalThis.location): boolean {
  return page?.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(page.hostname);
}

/** The address of a tree's file on its preview's own origin. */
export function htmlPreviewUrl(
  id: string,
  path: string,
  page: PageAddress = globalThis.location,
): string {
  const port = page.port ? `:${page.port}` : "";
  return `http://${id}.localhost${port}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** How one HTML file tab is shown. */
export interface HtmlView {
  source: boolean;
  onSource(source: boolean): void;
  /** Gives the address that shows the file as a page. */
  open(path: string): Promise<string>;
}

const VIEWS = ["Preview", "Source"] as const;

/**
 * An HTML file shown as a page, or as source in `children`. The page runs in a frame on an
 * origin of its own and loads again when the file changes. It cannot move Code60's window.
 */
export function HtmlFile({
  path,
  view,
  version,
  children,
}: {
  path: string;
  view: HtmlView;
  /** Changes with the file; undefined until the file was first read. */
  version: string | undefined;
  children: ReactNode;
}) {
  const { source, open, onSource } = view;
  const [page, setPage] = useState<{ url?: string; error?: string }>({});
  const [reloads, setReloads] = useState(0);
  // Reload asks for the address again too: a restarted backend has forgotten the old one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  useEffect(() => {
    if (source) return;
    let current = true;
    open(path).then(
      (url) => {
        if (current) setPage({ url });
      },
      (cause) => {
        if (current) setPage({ error: errorMessage(cause) });
      },
    );
    return () => {
      current = false;
    };
  }, [open, path, source, reloads]);
  return (
    <>
      <div className="html-preview-toolbar">
        <div className="html-preview-views">
          <ContentSwitcher
            size="sm"
            selectedIndex={source ? 1 : 0}
            onChange={({ name }) => onSource(name === "Source")}
            aria-label="Show file as"
          >
            {VIEWS.map((name) => (
              <Switch key={name} name={name} text={name} />
            ))}
          </ContentSwitcher>
        </div>
        {!source && (
          <>
            <AppButton
              type="button"
              className="icon-button"
              aria-label="Reload preview"
              data-tooltip="Reload"
              onClick={() => setReloads((count) => count + 1)}
            >
              <Renew />
            </AppButton>
            {page.url && (
              <a
                className="html-preview-open"
                href={page.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open in browser
                <Launch aria-hidden="true" />
              </a>
            )}
          </>
        )}
      </div>
      {source ? (
        children
      ) : page.error ? (
        <ErrorNotice message={page.error} />
      ) : page.url && version !== undefined ? (
        <iframe
          key={`${page.url} ${version} ${reloads}`}
          className="html-preview-frame"
          title={`Preview of ${path}`}
          src={page.url}
          // Its own origin, never Code60's, so it may keep that origin: module scripts, fonts
          // and storage need it. Moving the top window stays forbidden.
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
        />
      ) : (
        <p className="files-status" role="status">
          Loading preview…
        </p>
      )}
    </>
  );
}
