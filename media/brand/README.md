# Code60 brand assets

**Use one mark per layout.** The Code60 wordmark and the rounded-square 60 cutout must never appear together on the same screen, page, slide or graphic.

Open the [interactive style guide](style-guide.html) locally in a browser for sizing, spacing, and downloadable artwork. The guide works offline. The [six-page PDF](style-guide.pdf) is ready to print.

| Asset | Use | Vector | Transparent PNG |
| --- | --- | --- | --- |
| Wordmark | Full name in IBM Plex Sans Semibold (oxblood `#4A0404` on light, white `#FFFFFF` on dark/oxblood) for headers and covers | [SVG](code60-wordmark.svg) | [2400 × 515](code60-wordmark.png) |
| Standalone logo | White DSEG7 Classic Bold digits in an oxblood (`#4A0404`) rounded square for compact placements | [SVG](code60.svg) | [2000 × 1580](code60.png) |

The SVGs contain font outlines. The HTML guide embeds its fonts and their license notices. Its four downloads match the artwork in this directory.

## In the app

The splash screen and browser home link use live text in IBM Plex Sans Semibold. When the wordmark is visible, the built-in agent uses Carbon’s bot icon. The desktop title bar omits the wordmark, so the agent can use the rounded-square 60 cutout.

After updating `code60.svg`, run `node scripts/generate-icon.mjs` from the repository root with Playwright Chromium installed. This refreshes the favicon, agent artwork, desktop PNG and Windows ICO.

See the [Code60 trademark policy](../../TRADEMARKS.md) for usage permissions.
