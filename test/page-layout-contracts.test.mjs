import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sheet = (name) =>
  readFileSync(new URL(`../src/renderer/styles/${name}.css`, import.meta.url), "utf8").replace(
    /\s+/g,
    " ",
  );
function rule(name, selector) {
  const css = readFileSync(new URL(`../src/renderer/styles/${name}.css`, import.meta.url), "utf8");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "\\s+");
  const match = css.match(new RegExp(`^\\s*${escaped}\\s*\\{[^}]*`, "m"));
  expect(match, `${name}: ${selector}`).not.toBeNull();
  return match[0].replace(/\s+/g, " ");
}

it("centers one compact left-aligned blank-tab action group without stretching its rows", () => {
  expect(rule("files", ".file-panel-empty")).toContain("place-items: center");
  const group = rule("files", ".file-panel-empty-actions");
  for (const value of [
    "display: flex",
    "flex-direction: column",
    "align-items: flex-start",
    "gap: 8px",
    "max-width: 100%",
    "text-align: left",
  ])
    expect(group).toContain(value);
  expect(group).not.toContain("flex: 1");
  expect(rule("files", ".file-panel-empty-actions button")).toContain("text-align: left");
});

it("keeps Relay and every outer page in the content track without feature-sheet overrides", () => {
  const directory = new URL("../src/renderer/styles/", import.meta.url);
  const placements = readdirSync(directory).flatMap((file) => {
    if (!file.endsWith(".css")) return [];
    const css = readFileSync(new URL(file, directory), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, declarations]) => {
      if (!selector.split(",").some((part) => part.trim().endsWith(".page-panel"))) return [];
      const column = declarations.match(/\bgrid-column\s*:\s*([^;}]+)/)?.[1].trim();
      return column ? [{ file, selector: selector.trim(), column }] : [];
    });
  });
  expect(placements).toEqual([{ file: "layout.css", selector: ".page-panel", column: "2" }]);
});

it("keeps unrelated controls square while Card primitives own migrated surfaces", () => {
  expect(sheet("tokens")).toContain("--button-radius: 0px");
  expect(sheet("tokens")).toContain("--chat-radius: 0px");
  expect(sheet("tokens")).toContain("--dialog-radius: 10px");
  expect(sheet("tokens")).toContain("--ui-radius: 0");
  for (const [file, selector] of [
    ["base", "button"],
    ["base", '[role="button"]'],
    ["base", ".button-group > button"],
  ])
    expect(rule(file, selector)).toContain("border-radius: var(--button-radius)");
  expect(rule("files", "#panel-chat")).toContain("border-radius: 0");
  expect(rule("files", "#panel-chat")).toContain("border: 0");
  expect(rule("layout", ".page-panel")).not.toContain("border-radius:");
  expect(rule("layout", ".page-panel")).toContain("padding: 1px");
  expect(sheet("base")).toContain('input[type="radio"] { border-radius: 50%; }');
  expect(rule("base", 'input[type="checkbox"][role="switch"]')).toContain(
    "border-radius: var(--ui-radius)",
  );
  expect(
    rule(
      "base",
      'input[type="checkbox"][role="switch"]::before, input[type="checkbox"][role="switch"]:checked::before',
    ),
  ).toContain("border-radius: var(--ui-radius)");
  expect(sheet("tokens")).toContain("--settings-card-radius: 0px");
  expect(rule("settings", ".settings-card")).toContain(
    "border-radius: var(--settings-card-radius)",
  );
  expect(rule("settings", ".settings-group")).toContain(
    "border-radius: var(--settings-card-radius)",
  );
  expect(rule("settings", ".table-density-selector")).toContain("border-radius: var(--ui-radius)");
  for (const selector of ["dialog:not(.splash)", '[role="dialog"]'])
    expect(rule("overlays", selector)).toContain("border-radius: var(--dialog-radius)");
  for (const selector of ["[popover]", ".mode-menu"])
    expect(rule("overlays", selector)).toContain("border-radius: var(--ui-radius)");
});

it("lets the Bubble primitive own human chrome without rounding automatic prompts or code", () => {
  const humanBubble = rule("chat", ".event.prompt:where(:not(.automatic)) pre");
  expect(humanBubble).toContain("padding: 12px 18px");
  expect(humanBubble).not.toMatch(/background:|border-radius:|color:/);
  const agentBubble = rule("chat", ".agent-message-bubble");
  expect(agentBubble).toContain("padding: 6px 18px 6px 0");
  expect(agentBubble).not.toMatch(/background:|border-radius:|color:/);
  expect(rule("chat", ".event.prompt pre")).not.toContain("color:");
  expect(rule("accessibility", ".event.prompt:not(.automatic) pre")).toContain(
    "background: Canvas",
  );
});

it("keeps every chat on one motionless surface with a fixed-height status row", () => {
  const chat = readFileSync(new URL("../src/renderer/carbon/chat.scss", import.meta.url), "utf8");
  // Nothing in a conversation slides, fades or eases: status and rows change in place.
  expect(chat).not.toMatch(/^\s*(transition|animation)[a-z-]*\s*:/m);
  expect(chat).not.toContain("@keyframes");
  expect(chat).not.toContain("scroll-behavior: smooth");
  expect(chat).toMatch(/\.chat-status \{[^}]*block-size: 1\.5rem/);
  // Steps are plain rows: no frame or fill around a tool call.
  expect(chat.match(/\.chat-step \{[^}]*\}/)?.[0]).not.toMatch(/border|background/);
  for (const retired of [
    ".chat-message-layout",
    ".activity-display",
    ".activity-details",
    ".chat-connecting",
    ".event.toolCall",
    "chat-reply-enter",
    "cds-aichat-container",
  ])
    expect(sheet("chat"), retired).not.toContain(retired);
  for (const token of [
    "--chat-reply-duration",
    "--chat-scroll-response",
    "--chat-activity-duration",
  ])
    expect(sheet("tokens")).not.toContain(token);
});

it("doubles the margin above user message boxes and tightens the Sent by / Copy row below them", () => {
  const chat = readFileSync(new URL("../src/renderer/carbon/chat.scss", import.meta.url), "utf8");
  expect(chat).toMatch(
    /\.chat-row \+ \.chat-row\[data-kind='prompt'\],\s*\.chat-row \+ \.chat-row\[data-kind='saved'\]:has\(\.event\.prompt\) \{\s*margin-block-start: var\(--chat-row-gap\);/,
  );
  expect(chat).toMatch(
    /\.chat-row \.event\.prompt > \.sent-message \{[^}]*padding-block-start: 0;[^}]*border-block-start: 0;/,
  );
  expect(chat).toMatch(
    /\.chat-row \.event\.prompt > \.message-copy \.cds--btn \{[^}]*min-block-size: 1\.5rem;[^}]*block-size: 1\.5rem;[^}]*padding-block: 0;/,
  );
  expect(chat).toContain(
    "calc(max(24px, 1.5 * var(--text-size, 13px)) + 1px - #{space.$spacing-04})",
  );
  expect(rule("chat", ".event.prompt .message-copy")).toContain("margin-top: 1px");
  expect(rule("chat", ".event.prompt > .sent-message:not([open])")).toContain("margin-top: 1px");
  expect(rule("chat", ".event.prompt > .sent-message[open]")).toContain("margin-top: 2px");
});

it("keeps :has() off the elements that contain the whole application", () => {
  // A :has() on a root element makes the browser restyle everything under it whenever any
  // element is added anywhere in the page, which is every streamed chat update.
  const directory = new URL("../src/renderer/styles/", import.meta.url);
  const rooted = readdirSync(directory).flatMap((file) => {
    if (!file.endsWith(".css")) return [];
    const css = readFileSync(new URL(file, directory), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    return [...css.matchAll(/([^{}]+)\{/g)].flatMap(([, selectors]) =>
      selectors
        .split(",")
        .map((selector) => selector.trim())
        .filter((selector) =>
          /^(html|body|:root|#root|\.carbon-app|\.app|\.app-workspace)(\[[^\]]*\])?:has\(/.test(
            selector,
          ),
        )
        .map((selector) => `${file}: ${selector}`),
    );
  });
  expect(rooted).toEqual([]);
});

it("preserves the content header clearance with the persistent toggle in the native-control row", () => {
  expect(rule("layout", ".app-workspace")).toContain(
    "grid-template-columns: var(--sidebar-track-width) minmax(0, 1fr)",
  );
  expect(rule("layout", ".app-workspace")).toContain("row-gap: 0");
  expect(rule("layout", ".page-panel")).toContain("grid-column: 2");
  expect(rule("layout", ".page-panel")).toContain("grid-row: 2");
  expect(rule("layout", ".workspace-header")).toContain("grid-column: 2");
  expect(rule("layout", ".workspace-header")).toContain("grid-row: 1");
  expect(rule("layout", ".workspace-header")).toContain("align-items: flex-start");
  expect(rule("layout", ".workspace-header")).toContain("padding: 6px 0");
  expect(rule("layout", ".workspace-breadcrumbs")).toContain(
    "padding: 2px var(--header-side-padding)",
  );
  expect(rule("layout", ".workspace-breadcrumbs")).toContain("border-radius: 5px");
  expect(rule("layout", ".workspace-breadcrumbs")).toContain("--nb-card-shadow: none");
  expect(rule("layout", ".workspace-breadcrumbs")).toContain(
    "--nb-card-fill: var(--card-header-fill)",
  );
  expect(rule("layout", ".workspace-breadcrumbs")).toContain(
    "margin-right: var(--breadcrumb-right-inset, 0px)",
  );
  expect(rule("layout", ".workspace-breadcrumbs")).toContain(
    "--header-side-padding: calc((var(--page-padding) - 1px) / 2)",
  );
  expect(rule("navigation", ".sidebar")).toContain("grid-row: 1 / -1");
  expect(rule("navigation", ".sidebar")).toContain(
    "padding: 0 0 0 calc(4px * var(--sidebar-reveal))",
  );
  expect(rule("navigation", '.sidebar[data-open="false"]')).toContain("visibility: hidden");
});

it("anchors panel toggles to a stationary main-card row with content clearance", () => {
  const toggle = rule("navigation", ".sidebar-toggle");
  expect(toggle).toContain("position: relative");
  expect(toggle).toContain("pointer-events: auto");
  expect(toggle).toContain("-webkit-app-region: no-drag");
  expect(rule("layout", ".workspace-panel-controls")).toContain("grid-row: 2");
  expect(rule("layout", ".workspace-panel-controls")).toContain(
    "var(--breadcrumb-right-inset, 0px)",
  );
});

it("matches the toggle to footer glyphs and keeps project/chat label colors stable", () => {
  for (const [file, selector] of [
    ["navigation", ".sidebar-toggle"],
    ["footer", ".footer-sidebar > .icon-button"],
  ])
    expect(rule(file, selector)).toContain("color: var(--muted)");
  for (const selector of [".chat-page-heading", ".project-chat-heading", ".chat-sidebar-row"])
    expect(rule("navigation", selector)).toContain("color: var(--text)");
  expect(rule("navigation", ".chat-page-heading .page-group-toggle:not(:disabled)")).toContain(
    "color: inherit",
  );
  expect(sheet("navigation")).toContain(
    ".sidebar .chat-sidebar-row > .chat-sidebar-entry:not(:disabled), .sidebar .project-chat-heading > .project-chat-name:not(:disabled) { color: inherit;",
  );
});

it("animates sidebar reveal separately from resizing and respects accessible motion settings", () => {
  expect(rule("tokens", "@property --sidebar-reveal")).toContain('syntax: "<number>"');
  expect(rule("tokens", "@property --sidebar-reveal")).toContain("initial-value: 1");
  expect(rule("layout", ".app")).toContain("--sidebar-reveal var(--motion) var(--ease)");
  expect(rule("layout", ".app")).toContain(
    "--sidebar-track-width: calc(var(--sidebar-expanded-width) * var(--sidebar-reveal))",
  );
  expect(rule("layout", ".app-workspace")).not.toContain("transition:");
  expect(rule("navigation", ".sidebar")).toContain("opacity var(--motion) var(--ease)");
  expect(rule("navigation", ".sidebar")).toContain("visibility var(--motion) allow-discrete");
  expect(rule("navigation", '.sidebar[data-open="false"]')).toContain("opacity: 0");
  expect(sheet("accessibility")).toContain(
    "@media (prefers-reduced-motion: reduce), (forced-colors: active) { .app, .sidebar,",
  );
  expect(
    rule(
      "accessibility",
      ".sidebar :is(.page-group-pages, .project-chat-pages, .chat-worker-children)",
    ),
  ).toContain("transition: none");
});

it("squares sidebar items uniformly and marks only the header weight while keeping the sidebar borderless", () => {
  expect(rule("navigation", ".sidebar button")).toContain(
    "border-radius: var(--nav-row-top-radius, 0px)",
  );
  expect(rule("navigation", ".sidebar [data-card-first]")).toContain("--nav-row-top-radius: 0px");
  expect(sheet("navigation")).not.toContain("data-card-last");
  expect(rule("navigation", '.sidebar [data-nav-active="true"]')).toContain(
    "border-radius: var(--nav-row-top-radius, 0px)",
  );
  expect(sheet("navigation")).not.toContain('.sidebar [data-nav-active="true"]::after');
  expect(rule("navigation", ".sidebar-content")).toContain("padding: 0");
  expect(rule("navigation", ".sidebar")).toContain("border: 0");
  expect(sheet("layout")).not.toMatch(/\.app-workspace:has\([^}]+::before/);
});

it("moves the visible trail into the header without reserving the original title space", () => {
  expect(rule("layout", ".workspace-header")).toContain("grid-template-columns: minmax(0, 1fr)");
  expect(rule("layout", ".workspace-breadcrumbs")).toContain("grid-column: 1");
  expect(rule("layout", ".workspace-breadcrumbs")).toContain("-webkit-app-region: no-drag");
  expect(rule("navigation", ".page-title-placeholder")).toContain("display: none");
  expect(rule("chat", ".worker-chat-identity .worker-chat-subtitle")).toContain(
    "calc(var(--page-title-space-size, 64px) + 8px)",
  );
});

it("positions global history and utilities inside the Carbon product header", () => {
  const css = readFileSync(
    new URL("../src/renderer/carbon/application.scss", import.meta.url),
    "utf8",
  );
  expect(css).toContain(".carbon-app .product-header");
  expect(css).toMatch(/\.sidebar-history\s*\{\s*position:\s*static/);
  expect(css).toMatch(/\.product-utilities\s*\{[^}]*margin-inline-start:\s*auto/);
});

it("keeps sidebar backgrounds separate from sharp controls and outlined composers", () => {
  expect(rule("navigation", ".sidebar")).toContain("background: transparent");
  expect(rule("navigation", ".sidebar")).toContain("--control-fill: transparent");
  for (const token of ["--composer-bg", "--composer-focus-bg"])
    expect(sheet("tokens").match(new RegExp(`${token}:`, "g"))).toHaveLength(2);
  expect(sheet("accessibility")).toContain("outline: 2px solid Highlight");
});

it("aligns page-title blocks at the shared workspace origin instead of page-specific top padding", () => {
  for (const [file, selector] of [
    ["search", ".search-page"],
    ["system-manager", ".system-manager-page"],
  ])
    expect(rule(file, selector)).toMatch(/padding: 0 var\(--page-padding\)/);
  for (const [file, selector] of [
    ["tables", ".table-controls"],
    ["settings", ".settings-section-header"],
    ["settings", ".settings-title"],
    ["chat", ".orchestration-chat-heading"],
  ])
    expect(rule(file, selector)).toContain("align-items: flex-start");
  expect(rule("tables", ".table-title")).toContain("/ 1.25");
});

it("centers page artwork with wrapping titles while keeping action controls separate", () => {
  expect(rule("layout", ".content-page-title")).toContain("align-items: center");
  expect(rule("layout", ".content-page-title")).toContain("gap: 8px");
  expect(rule("layout", ".content-page-title")).toContain("overflow-wrap: anywhere");
  expect(rule("layout", ".content-page-heading")).toContain("gap: 12px");
});

it("scrolls Home's destination rows without clipping on short windows", () => {
  expect(rule("home", ".home-content")).toContain("overflow: auto");
});

it("aligns wrapped and unwrapped settings in the shared reading column", () => {
  expect(rule("settings", ".settings-section")).toContain("inline-size: min(100%, 46rem)");
  expect(rule("settings", ".settings-page")).toContain("padding: 0");
  const wrapper = rule("overlays", ".database-dependent-controls");
  expect(wrapper).toContain("padding: 0");
  expect(wrapper).toContain("min-width: 0");
  expect(rule("tables", ".sessions")).toContain("min-width: 0");
  expect(rule("tables", ".sessions")).toContain("max-width: 100%");
});

it("retains independent Card Titles typography for the remaining shared grids", () => {
  expect(rule("tables", ".table-card-title")).toContain("var(--card-size, 22px)");
  expect(rule("tables", ".table-card-title")).not.toContain("--title-size");
});

it("adds the shared header gap to content pages but excludes navigation-card and chat headers", () => {
  expect(sheet("tokens")).toContain("--page-header-gap: 24px");
  for (const [file, selector] of [
    ["layout", ".content-page-header-slot"],
    ["settings", ".settings-section-header:has(.page-breadcrumbs)"],
    [
      "tables",
      ".table-controls:has(> .page-breadcrumbs:not(.page-title-placeholder)):not( .home-page > .table-controls )",
    ],
    ["search", ".search-page > .page-breadcrumbs"],
  ])
    expect(rule(file, selector)).toContain("var(--page-header-gap)");
  expect(sheet("chat")).not.toContain("--page-header-gap");
});

it("draws one thin keyboard focus line and keeps the older focus borders and Carbon rings off", () => {
  expect(sheet("tokens")).toContain("--focus-outline: transparent");
  expect(sheet("tokens")).toContain("--focus-shadow: none");
  expect(sheet("tokens")).toContain("--focus-inset-shadow: none");
  expect(sheet("tokens")).not.toContain("data-focus-highlight");
  expect(sheet("base")).toContain(
    ":focus, :focus-visible { outline: none; outline-width: 0; outline-color: transparent; }",
  );
  expect(sheet("base")).not.toContain("data-focus-highlight");
  const accent = readFileSync(
    new URL("../src/renderer/carbon/_accent.scss", import.meta.url),
    "utf8",
  );
  expect(accent).toContain("--cds-focus: transparent");
  expect(accent).toContain("--cds-focus-inset: transparent");
  expect(accent).toContain("--cds-focus-inverse: transparent");
  expect(accent).toContain("--cds-button-focus-color: transparent");
  // The accessibility layer is last, so its line shows over every outline reset above.
  const accessibility = sheet("accessibility");
  expect(accessibility).toContain("--code60-focus: #393939;");
  expect(accessibility).toContain("--code60-focus: #d0d0d0;");
  expect(accessibility).toMatch(
    /:focus-visible:not\([^{]*\) \{ outline: 1px solid var\(--code60-focus\); outline-offset: -1px; \}/,
  );
  // A control that hides the input taking focus shows the line on the part that is visible.
  expect(accessibility).toMatch(
    /\.cds--toggle__button:focus-visible \+ \.cds--toggle__label \.cds--toggle__switch::after, \.project-selector-row > label:has\(:focus-visible\) \{ outline: 1px solid var\(--code60-focus\); outline-offset: 1px; \}/,
  );
  expect(accessibility).toContain(".segmented-option:has(input:focus-visible) {");
  // A segmented option is built on a radio button; it takes the one line, not a ring on its mark.
  expect(accessibility).toContain(
    ".cds--radio-button:focus-visible:not(.segmented-option *) + .cds--radio-button__label .cds--radio-button__appearance,",
  );
});

it("keeps the resize-driven title bar environment variables out of every style sheet", () => {
  // One of them changes on every step of a window resize, and each change restyles the whole
  // page; src/renderer/title-bar-area.ts publishes the insets instead.
  const root = new URL("../src/renderer/", import.meta.url);
  const sheets = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) =>
    /\.s?css$/.test(file),
  );
  expect(sheets.length).toBeGreaterThan(10);
  const offenders = sheets.filter((file) =>
    /env\(\s*titlebar-area/.test(readFileSync(new URL(file, root), "utf8")),
  );
  expect(offenders).toEqual([]);
});

it("caps every page but the full-width ones at the standard content width", () => {
  // src/renderer/page-width.ts lists the pages that set data-page-width="full".
  const app = readFileSync(
    new URL("../src/renderer/carbon/application.scss", import.meta.url),
    "utf8",
  ).replace(/\s+/g, " ");
  for (const part of [
    "--page-content-max: 64rem;",
    ".page-panel:not([data-page-width='full']) {",
    "> .content-page-header-slot { max-inline-size: var(--page-content-max); }",
    "padding-inline-end: max(0px, 100% - var(--page-content-max));",
    "#panel-settings:has(.settings-section) { --page-content-max: 46rem; }",
  ])
    expect(app).toContain(part);
});

it("lets only the spotlight on a working label and pulse bars animate inside the left sidebar", () => {
  const nav = sheet("navigation");
  // The spotlight is drawn on the label itself, so nothing else is let through: no other element
  // and no pseudo-element animates, and nothing at all has a transition.
  expect(nav).toContain(
    [
      ".app-sidebar,",
      ".app-sidebar :not([data-spotlight], [data-pulse]),",
      ".app-sidebar *::before,",
      ".app-sidebar *::after {",
      "animation: none !important;",
      "}",
    ].join(" "),
  );
  expect(nav).toContain(".app-sidebar *::after { transition: none !important; }");
  expect(nav).not.toContain("agent-working-slot");
  // Chat content has no transitions either; the spotlight there is an animation.
  const chat = sheet("chat");
  expect(chat).not.toContain("wheel-spinner");
  expect(chat).not.toContain("[data-working]");
});
