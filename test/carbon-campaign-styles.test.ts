import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { expect, it } from "vitest";

// Compiled once, while the file loads: application.scss with all of Carbon is slow to build on a
// loaded runner, and a test's own time limit does not cover module loading.
const compiled = (file: string) =>
  compile(fileURLToPath(new URL(`../src/renderer/carbon/${file}`, import.meta.url)), {
    loadPaths: [fileURLToPath(new URL("../node_modules", import.meta.url))],
    logger: { warn: () => {}, debug: () => {} },
  }).css;
const css = compiled("campaigns.scss");
const app = compiled("application.scss");
const chat = compiled("chat.scss");
const tabs = compiled("chat-tabs.scss");

/** Strip `@media (forced-colors: active)` blocks, which keep the outlines high contrast needs. */
const stripForced = (source: string) => {
  const blocks: string[] = [];
  let rest = source;
  for (;;) {
    const start = rest.indexOf("@media (forced-colors: active)");
    if (start < 0) break;
    let depth = 0;
    let end = rest.indexOf("{", start);
    for (; end < rest.length; end++) {
      if (rest[end] === "{") depth++;
      if (rest[end] === "}" && --depth === 0) break;
    }
    blocks.push(rest.slice(start, end + 1));
    rest = rest.slice(0, start) + rest.slice(end + 1);
  }
  return { blocks: blocks.join("\n"), rest };
};
const forced = stripForced(css);
const chatForced = stripForced(chat);
const tabsForced = stripForced(tabs);

/** The declarations of every rule with a selector that ends with the given text. */
const rule = (selectorEnd: string, source = css) => {
  const found = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) =>
      selector
        ?.trim()
        .split(/,\s*/)
        .some((part) => part.endsWith(selectorEnd)),
    )
    .map(([, , body]) => body ?? "");
  if (found.length === 0) throw new Error(`no rule for ${selectorEnd}`);
  return found.join("\n");
};

it("keeps campaign accordions compact and free of dividers and shadows", () => {
  const card = rule(".campaign-card", forced.rest);
  expect(rule(".campaign-list")).not.toContain("gap:");
  expect(card).not.toContain("border");
  expect(rule(".campaign-card-body .cds--accordion > .cds--accordion__item")).toContain(
    "border-block: 0",
  );
  expect(rule(".campaign-section-body")).toContain("padding-block-end: 0.125rem");
  expect(forced.rest).not.toContain(".campaign-card::before");
  expect(forced.rest).not.toContain(".campaign-heading::before");
  expect(forced.blocks).toMatch(/\.campaign-card\s*\{\s*border: 1px solid CanvasText/);
  expect(css).not.toMatch(/\.campaign-card\s*\{[^}]*box-shadow/);
});

it("separates adjacent tabs with a neutral line and marks the active tab by its surface", () => {
  expect(tabs).not.toMatch(/\.chat-view-header[^{]*::before/);
  expect(rule(".chat-view-header", tabs)).toContain(
    "border-block-end: 1px solid var(--cds-border-subtle-01)",
  );
  for (const part of [
    ".chat-tab-strip",
    ".chat-tab",
    ".chat-tab-divider",
    ".carbon-app .chat-tab-strip .chat-tab-add",
  ])
    expect(rule(part, tabs), part).toContain("box-shadow: none");
  expect(rule(".chat-tab", tabs)).toContain("border: 0");
  const separator = rule(".chat-tab + .chat-tab > .chat-tab-button::after", tabsForced.rest);
  expect(separator).toContain("border-inline-start: 1px solid var(--cds-border-subtle-01)");
  expect(separator).toContain("position: absolute");
  expect(separator).toContain("inset-block: 0");
  expect(separator).toContain("inset-inline-start: 0");
  expect(separator).toContain("pointer-events: none");
  const active = rule(".chat-tab[data-selected]", tabsForced.rest);
  expect(active).toContain("background: var(--cds-background)");
  expect(active).toContain("box-shadow: none");
  expect(active).not.toContain("--cds-border-interactive");
  expect(active).not.toContain("border-block-end");
  expect(rule(".chat-tab[data-owner]", tabsForced.rest)).not.toContain("inset 0 2px");
  expect(rule(".chat-tab[data-dragging]", tabsForced.rest)).toContain("opacity: 0.5");
  expect(rule(".chat-tab[data-drop]::after", tabsForced.rest)).toContain(
    "background: light-dark(black, white)",
  );
  expect(tabsForced.blocks).toMatch(/\.chat-tab\[data-drop\]::after\s*\{\s*background: Highlight/);
  const composer = rule(".chat-composer", chatForced.rest);
  expect(composer).toContain("border: 0");
  expect(composer).toContain("border-radius: 3px");
  expect(composer).toContain("background: #efefef");
  expect(composer).toContain("box-shadow: 0 1px 2px 0");
  const promptRow = rule(".chat-row .event.prompt", chatForced.rest);
  expect(promptRow).toContain("inline-size: 100%");
  expect(promptRow).toContain("max-inline-size: 100%");
  const humanBubble = rule(".carbon-app .transcript-content[data-variant=human]", app);
  expect(humanBubble).toContain("inline-size: 100%");
  expect(humanBubble).toContain("align-content: center");
  expect(humanBubble).toContain("text-align: start");
  expect(humanBubble).toContain("border-radius: 3px");
  expect(rule(".carbon-app[data-color-scheme=dark] .chat-composer", chatForced.rest)).toContain(
    "background: var(--cds-layer-02)",
  );
  expect(rule(".carbon-app[data-color-scheme=dark] .chat-surface", chatForced.rest)).toContain(
    "--chat-byline-rule-color: #8d8d8d",
  );
  expect(chatForced.blocks).toMatch(/\.chat-composer\s*\{\s*border: 1px solid CanvasText/);
  // Compact (~30% shorter) chat assistant header controls (1.625rem controls inside 2.125rem row).
  expect(
    rule(
      ".carbon-app .chat-conversations .chat-view-header > .campaign-heading .content-page-heading",
      tabsForced.rest,
    ),
  ).toContain("min-block-size: 2.125rem");
  expect(tabsForced.rest).not.toContain(".chat-view-switcher");
  expect(rule(".chat-sidecar", tabsForced.rest)).toContain(
    "border-inline-start: 1px solid var(--cds-border-subtle-01)",
  );
  expect(rule(".chat-sidecar", tabsForced.rest)).toContain(
    "background: var(--code60-sidebar-surface, var(--cds-layer-01))",
  );
  expect(tabsForced.blocks).toMatch(
    /\.chat-sidecar\s*\{\s*border-inline-start: 1px solid CanvasText/,
  );
  const appForced = stripForced(app);
  expect(rule(".carbon-app .app-sidebar:not([hidden])", appForced.rest)).toContain(
    "border-inline-end: 1px solid var(--cds-border-subtle-01)",
  );
  expect(rule(".carbon-app .app-sidebar:not([hidden])", appForced.rest)).toContain(
    "background: var(--code60-sidebar-surface)",
  );
  expect(rule(".carbon-app .chat-sidecar .file-panel", appForced.rest)).toContain(
    "background-color: var(--code60-sidebar-surface)",
  );
  expect(appForced.blocks).toMatch(
    /\.carbon-app \.app-sidebar:not\(\[hidden\]\)\s*\{\s*border-inline-end: 1px solid CanvasText/,
  );
  expect(
    rule(".chat-view-header > .campaign-brief .cds--accordion__heading", tabsForced.rest),
  ).toContain("min-block-size: 1.625rem");
});

it("gives every tab the same width, which they give up together once the strip is full", () => {
  const tab = rule(".chat-tab", tabs);
  expect(tab).toContain("inline-size: 14rem");
  expect(tab).toContain("flex: 0 1 auto");
  expect(tab).toContain("min-inline-size: 5rem");
  expect(tab).not.toContain("max-inline-size");
  const sidecar = rule(".chat-sidecar-tab-strip .chat-tab", tabs);
  expect(sidecar).toContain("inline-size: 11rem");
  expect(sidecar).toContain("flex: 0 1 auto");
  expect(sidecar).not.toContain("max-inline-size");
});

it("runs a tab's title up to its close button and fades out a title that is cut off", () => {
  const button = rule(".carbon-app .chat-tab-strip .chat-tab-button", tabs);
  expect(button).toContain("justify-content: flex-start");
  expect(button).toContain("padding-inline: 15px 0");
  // No slot for activity: a working chat's title carries the spotlight itself.
  expect(tabs).not.toContain("agent-working-slot");
  const label = rule(".chat-tab-label", tabs);
  expect(label).toContain("text-overflow: clip");
  expect(label).not.toContain("ellipsis");
  // Only a title that is cut off fades (tab-label.tsx marks it); a short one is never dimmed.
  expect(rule(".chat-tab-label[data-clipped]", tabs)).toContain(
    "mask-image: linear-gradient(to right, #000 calc(100% - 1rem), transparent)",
  );
  expect(rule(".chat-tab-label[data-clipped]:dir(rtl)", tabs)).toContain("to left");
  // Preview tabs italicize their title; kept tabs bold it inside the tab's fixed inline-size.
  const preview = rule(".chat-tab[data-preview] .chat-tab-label", tabs);
  expect(preview).toContain("font-style: italic");
  expect(preview).toContain("font-weight: 400");
  const kept = rule(".chat-tab:not([data-preview]) .chat-tab-label", tabs);
  expect(kept).toContain("font-style: normal");
  expect(kept).toContain("font-weight: 600");
  // The chat history resize splitter shows its visible line via data-hover (after the 300ms delay
  // matching Monaco Sash) or while dragging, not immediately on raw :hover.
  expect(rule(".chat-history-resize[data-hover]", app)).toContain("box-shadow: inset -2px 0 0");
  expect(app).not.toContain(".chat-history-resize:hover");
  // Sidebar agent rows bold their label when they have an active permanent (kept) tab open.
  expect(rule("[data-kept-tab]::part(name)", app)).toContain("font-weight: 600");
  expect(rule(".campaign-agent .campaign-row[data-kept-tab] .campaign-row-name", css)).toContain(
    "font-weight: 600",
  );
  // Unhovered/unselected tabs let the label extend into the close button's space on the right
  // without overlapping .chat-tab-close or intercepting its pointer events.
  expect(rule("[data-selected]) .chat-tab-label", tabs)).toContain(
    "margin-inline-end: calc(-1.5rem - 0.25rem + 0.5rem)",
  );
  expect(rule("[data-selected]) .chat-tab-label", tabs)).toContain("pointer-events: none");
});

it("uses the sidebar surface and body type for the campaign and its nested accordion", () => {
  expect(rule(".campaign-card", forced.rest)).toContain(
    "background: var(--code60-sidebar-surface)",
  );
  const headerRow = rule(".carbon-app .campaign-card-header > .campaign-row", forced.rest);
  expect(headerRow).toContain("font-size: var(--cds-body-01-font-size, 0.875rem)");
  expect(headerRow).not.toContain("font-weight: 700");
  // Its chevron is a target at least 40px square, as tall as the header, which keeps its height;
  // its glyph stays at the rows' right edge.
  const chevron = rule(".carbon-app .campaign-card-header > .campaign-toggle", forced.rest);
  expect(chevron).toContain("align-self: stretch");
  expect(chevron).toContain("min-inline-size: 2.5rem");
  expect(headerRow).toContain("min-block-size: 2.5rem");
  expect(rule(".campaign-line:has(> .campaign-row[aria-current=true])")).toContain(
    "background: var(--cds-layer-selected-01)",
  );
  const current = rule(".carbon-app .campaign-card-header > .campaign-row[aria-current=true]");
  expect(current).toContain("box-shadow: inset 3px 0 0 var(--cds-border-interactive)");
  expect(css).not.toContain(".campaign-card-header .agent-working-slot");
  expect(rule(".campaign-card-body > .cds--accordion")).toContain(
    "padding-inline-start: var(--campaign-indent, 1.5rem)",
  );
  for (const level of [".campaign-card-body > .cds--accordion", ".campaign-section-body"]) {
    const guide = rule(`${level}::after`);
    expect(guide).toContain("inset-block: 0");
    expect(guide).toContain(
      "border-inline-start: 1px solid color-mix(in srgb, var(--cds-icon-secondary) 20%, transparent)",
    );
    expect(guide).toContain("pointer-events: none");
  }
  // The old tab strip is gone.
  expect(css).not.toContain("campaign-card-tabs");
  expect(css).not.toContain("cds--content-switcher");
});

it("leaves row contents borderless and keeps progress visible in forced colors", () => {
  for (const inside of [
    ".campaign-box",
    ".campaign-line",
    ".campaign-bar",
    ".campaign-step",
    ".campaign-section-heading",
    ".campaign-section-label.cds--accordion__title",
  ])
    expect(rule(inside, forced.rest), inside).not.toMatch(/border[\w-]*:\s*1px/);
  // The bar keeps a track, so the steps still to do read against the card.
  expect(rule(".campaign-bar", forced.rest)).toContain("background: var(--cds-layer-accent-01)");
  expect(forced.blocks).toMatch(/\.campaign-bar\s*\{\s*border-block-start: 1px solid CanvasText/);
});

it("paints the unread dot in the row's own text color, where the system picks colors too", () => {
  // A shape filled with currentColor: where the system picks colors, a hovered or selected row may
  // draw HighlightText on Highlight, and the forced text color is what fills the dot. No rule pins
  // it to one system color or opts it out of forced colors.
  const dot = rule(".campaign-unread", forced.rest);
  expect(dot).toContain("fill: currentColor");
  expect(dot).not.toMatch(/background|forced-color-adjust/);
  // Every unread dot sits in one shared column just left of the chevron slot, after any state word,
  // whether or not its row has a chevron.
  expect(dot).toContain("order: 1");
  expect(dot).toContain("margin-inline-end: calc(1rem + 0.5rem)");
  expect(rule(".campaign-row:has(+ .campaign-toggle) > .campaign-unread", forced.rest)).toContain(
    "margin-inline-end: 0",
  );
  expect(forced.blocks).not.toContain("campaign-unread");
});

it("puts every row's icon and label in shared columns, with none kept for activity, and the section labels with the labels", () => {
  // The icon column has one fixed size, filled or empty.
  const icon = rule(".campaign-card .campaign-row-icon");
  expect(icon).toContain("inline-size: 1rem");
  expect(icon).toContain("block-size: 1rem");
  // Rows, toggles and section labels all start from the same inset, with the same gaps.
  const row = rule(".carbon-app .campaign-row", forced.rest);
  expect(row).toContain("gap: 0.5rem");
  expect(css).not.toContain("campaign-group");
  // Narrow sidebars reduce both insets. The right one also clears the overlay scrollbar.
  const inset = "var(--campaign-inset, 1rem)";
  const end = `calc(${inset} + var(--overlay-scrollbar-size, 0px))`;
  expect(row).toContain(`padding: 0.25rem ${end} 0.25rem ${inset}`);
  const fold = rule(".campaign-section-toggle.cds--accordion__heading");
  expect(fold).toContain(`padding-inline: ${inset} ${end}`);
  expect(fold).toContain("gap: 0.5rem");
  expect(rule(".campaign-card [aria-expanded=true] > .cds--accordion__arrow")).toContain(
    "transform: rotate(-90deg)",
  );
  expect(rule(".campaign-card .campaign-bar")).toContain(
    "margin-inline-start: calc(1rem + 0.5rem)",
  );
  // Add aligns with the header chevron. The fold button fills the remaining space.
  expect(rule(".campaign-section-add)")).toContain(`padding: 0 ${end} 0 0.5rem`);
  expect(rule(".campaign-section-heading")).toContain("display: flex");
  expect(rule(".campaign-section-title")).toContain("flex: 1 1 auto");
  const split = ".campaign-section-heading:has(> .campaign-section-add) .campaign-section-toggle";
  expect(rule(split)).toContain("padding-inline-end: 0");
  expect(rule(split)).toContain("background: transparent");
  for (const state of [":hover", ":has(:focus-visible)"]) {
    expect(rule(`.campaign-section-heading:has(> .campaign-section-add)${state}`)).toContain(
      "background: var(--cds-layer-hover-01)",
    );
  }
  expect(rule(".campaign-row-detail")).toContain("margin-inline-start: auto");
  // Carbon supplies the typography. Keep long labels clear of Add.
  const label = rule(".campaign-section-label.cds--accordion__title");
  expect(label).toContain("text-overflow: ellipsis");
  expect(label).toContain("margin-inline-end: auto");
  expect(label).not.toMatch(/text-transform|font-weight/);
  expect(rule(".campaign-card-body")).not.toContain("padding-block-end");
});

it("uses a neutral header divider and white icons on the themed activity bar", () => {
  const header = (selectorEnd: string) => rule(selectorEnd, app);
  const appHeader = header(".carbon-app .product-header");
  expect(appHeader).toContain("background: var(--cds-background)");
  expect(appHeader).toContain("border-block-end: 1px solid var(--cds-border-subtle-01)");
  expect(header(".carbon-app .product-header .product-utilities")).toContain(
    "--cds-icon-primary: var(--cds-text-primary)",
  );
  expect(header(".carbon-app .product-header .product-utilities button")).toContain(
    "color: var(--cds-text-primary)",
  );
  expect(header(".carbon-app .product-header .product-utilities button")).toContain(
    "background: transparent",
  );
  const activityBar = header(".carbon-app .product-activity-bar");
  expect(activityBar).toContain("background: var(--code60-activity-bar-surface)");
  expect(activityBar).toContain("border-inline-end: 1px solid var(--code60-activity-bar-border)");
  expect(activityBar).toContain("--cds-icon-primary: var(--code60-white)");
  expect(header(".carbon-app .product-activity-bar .activity-bar-button.cds--btn svg")).toContain(
    "fill: currentColor",
  );
  expect(
    header(".carbon-app .product-activity-bar .activity-bar-button.cds--btn:hover:not(:disabled)"),
  ).toContain("color: var(--code60-white)");
});

/** The rules inside every media block that opens with `query`. */
const media = (query: string) =>
  [...css.matchAll(/@media ([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)]
    .filter(([, condition]) => condition?.includes(query))
    .map(([, , body]) => body ?? "")
    .join("\n");

it("pulses working PR bars 25% faster to white, omits pulsing on task home bars, and fades idle or blocked progress to 50% opacity", () => {
  expect(css).toMatch(/@property --campaign-pulse \{[^}]*syntax: "<number>";[^}]*inherits: true;/);
  expect(css).toMatch(/@keyframes campaign-pulse \{\s*50% \{\s*--campaign-pulse: 0;/);
  // Its length matches PULSE_MS (1.6s = 25% faster than 2s), and its delay is the one pulseDelay sets.
  expect(rule(".campaign-bar[data-pulse]", forced.rest)).toContain(
    "animation: campaign-pulse 1.6s ease-in-out var(--campaign-pulse-delay, 0ms) infinite",
  );
  expect(css).not.toContain(".campaign-home-task[data-pulse");
  for (const paused of [
    // The rule's selector list splits at the comma inside :is().
    ".campaign-bar[data-paused] :is(.campaign-bar-fill",
    ".campaign-home-task[data-paused] .cds--progress-bar__bar",
  ]) {
    expect(rule(paused, forced.rest)).toContain("opacity: 0.5");
  }
  // The filled part, or the track while nothing is filled, mixes all the way to white at --campaign-pulse: 0.
  for (const part of [
    // The rule's selector list splits at the comma inside :is().
    ".campaign-bar[data-pulse=fill] :is(.campaign-bar-fill",
    ".campaign-bar[data-pulse=track]",
  ]) {
    expect(rule(part, forced.rest)).toContain("calc(var(--campaign-pulse) * 100%)");
    expect(rule(part, forced.rest)).toContain("var(--code60-white, #ffffff)");
  }
});

it("stills pulsing bars for reduced motion and in high contrast", () => {
  for (const query of ["(prefers-reduced-motion: reduce)", "(forced-colors: active)"]) {
    const still = media(query);
    expect(rule(".campaign-bar[data-pulse]", still)).toContain("animation: none");
  }
});

it("marks a campaign that waits on the person with a yellow pill that becomes a square when narrow", () => {
  const pill = rule(".campaign-attention", forced.rest);
  expect(pill).toContain("background: #f1c21b");
  expect(pill).toContain("margin-inline-start: auto");
  expect(rule(".campaign-card", forced.rest)).toContain("container: campaign/inline-size");
  const narrow = /@container campaign \(max-width: 15rem\)\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/.exec(
    css,
  )?.[1];
  expect(narrow).toMatch(/\.campaign-attention\s*\{[^}]*inline-size: 0\.5rem/);
  // There an agent row's state word gives way, so its name keeps its room.
  expect(narrow).toMatch(/\.campaign-agent \.campaign-row-detail\s*\{\s*display: none/);
  expect(forced.blocks).toMatch(/\.campaign-attention\s*\{\s*border: 1px solid CanvasText/);
});

it("ships no small spinner: neither the wheel nor Carbon's own", () => {
  for (const sheet of [app, css, chat, tabs]) {
    expect(sheet).not.toContain("wheel-spin");
    expect(sheet).not.toContain("cds--loading");
  }
});

it("draws one spotlight for every working label: a continuous 3s single-stripe neutral loop", () => {
  const label = rule(".carbon-app [data-spotlight]", app);
  expect(label).toContain("-webkit-text-fill-color: transparent");
  expect(label).toContain("background-color: currentColor");
  expect(label).toContain("background-clip: text");
  expect(label).toContain("background-size: 200% 100%");
  expect(label).toContain("background-repeat: repeat-x");
  expect(label).toContain("var(--code60-spotlight-edge, var(--code60-spotlight-band))");
  // Single stripe: exactly two stops for the stripe (start and end of its plateau), not two separate bands.
  expect(label.match(/--code60-spotlight-edge/g)).toHaveLength(2);
  expect(label).toContain("animation: label-spotlight 3s linear infinite");
  // It changes paint only: nothing that could move or resize a label.
  expect(label).not.toMatch(/font|padding|margin|inline-size|block-size|display|position:/);
  // A label inside a shadow root gets the same rule on its part.
  const part = rule("[data-spotlight-host]::part(name)", app);
  expect(part).toContain("animation: label-spotlight 3s linear infinite");
  expect(part).toContain("background-size: 200% 100%");
  // So does a chat group's title, drawn in the group menu's shadow root.
  expect(rule("[data-spotlight-host]::part(title)", app)).toContain(
    "animation: label-spotlight 3s linear infinite",
  );
  // One speed and one width for all of them.
  expect(new Set(app.match(/animation: label-spotlight[^;]*/g))).toEqual(
    new Set(["animation: label-spotlight 3s linear infinite"]),
  );
  // Sweeping from 200% to 0% shifts a 200%-wide repeating tile right by one full tile, looping seamlessly.
  const sweep = app.slice(app.indexOf("@keyframes label-spotlight {"));
  expect(sweep).toMatch(/^[^{]*\{\s*from\s*\{\s*background-position-x: 200%;\s*\}/);
  expect(sweep).toMatch(/to\s*\{\s*background-position-x: 0%;/);
  // Right to left, it still runs from the start of the text to its end.
  expect(rule("[data-spotlight]:dir(rtl)", app)).toContain("animation-name: label-spotlight-rtl");
  // A hidden view holds it still.
  expect(rule("[data-animate=false] [data-spotlight]", app)).toContain(
    "animation-play-state: paused",
  );
  expect(rule("[inert] [data-spotlight]", app)).toContain("animation-play-state: paused");
});

it("shows a steady dotted underline in place of the spotlight for reduced motion and forced colors", () => {
  const block = (query: string) => {
    const found: string[] = [];
    for (let at = app.indexOf(query); at >= 0; at = app.indexOf(query, at + 1)) {
      let depth = 0;
      let end = app.indexOf("{", at);
      for (; end < app.length; end++) {
        if (app[end] === "{") depth++;
        if (app[end] === "}" && --depth === 0) break;
      }
      found.push(app.slice(at, end + 1));
    }
    return found.filter((text) => text.includes("[data-spotlight]")).join("\n");
  };
  for (const query of [
    "@media (prefers-reduced-motion: reduce)",
    "@media (forced-colors: active)",
  ]) {
    const still = rule(".carbon-app [data-spotlight]", block(query));
    expect(still, query).toContain("animation: none");
    expect(still, query).toContain("background: none");
    expect(still, query).toContain("-webkit-text-fill-color: currentColor");
    expect(still, query).toContain("text-decoration: underline dotted");
    expect(rule("[data-spotlight-host]::part(name)", block(query)), query).toContain(
      "text-decoration: underline dotted",
    );
  }
  // High contrast names no color of its own: the system picks every one.
  expect(block("@media (forced-colors: active)")).not.toMatch(/#[0-9a-f]{3,6}|gradient/);
});

it("keeps no slot or gutter for activity before a chat's name in the history", () => {
  expect(app).not.toContain("agent-working-slot");
  expect(app).not.toContain("[data-working]::part(name)");
  // Its selector holds commas, so the rule is cut out of the sheet by its text.
  const body = (selector: string) => {
    const start = app.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThan(-1);
    return app.slice(start, app.indexOf("}", start));
  };
  const row =
    ".carbon-chat-history-shell :is(cds-aichat-history-panel-item, cds-aichat-history-search-item)";
  // The mark starts the row, and the name follows it: 1rem of mark and a 0.375rem gap.
  expect(body(`${row}:is([data-agent], [data-handle-icon])::part(name)::before`)).toContain(
    "inset-inline-start: 0",
  );
  expect(body(`${row}::part(name)`)).toContain("padding-inline-start: 1.375rem");
  expect(body(`${row}::part(date)`)).toContain("padding-inline-start: 1.375rem");
  // A name is as wide as its text, up to the row, so the spotlight crosses the text itself.
  const hug = app.slice(app.lastIndexOf(`${row}::part(name) {`));
  expect(hug.slice(0, hug.indexOf("}"))).toContain("inline-size: auto");
  expect(hug.slice(0, hug.indexOf("}"))).toContain("max-inline-size: 100%");
});

it("keeps a row's name as wide as its text, so the spotlight crosses the text and not the row's spare room", () => {
  const name = rule(".campaign-row-name");
  // The room after the name is a margin, not part of the name's box; what follows it (a state
  // word, the unread dot) stays where it was.
  expect(name).toContain("flex: 0 1 auto");
  expect(name).toContain("margin-inline-end: auto");
  expect(name).toContain("text-overflow: ellipsis");
});
