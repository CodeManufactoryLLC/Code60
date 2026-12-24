import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

/** Sizes Windows asks for: tray and title bar (16 to 32), taskbar and lists (48, 64), large views (256). */
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

/** The application icon drawn at one size, as PNG bytes. */
async function render(browser, source, size) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  });
  try {
    await page.setContent(
      `<style>body{margin:0}img{display:block;width:100vw;height:100vh;object-fit:contain}</style><img src="${source}">`,
    );
    await page.locator("img").evaluate((image) => image.decode());
    return { size, png: await page.screenshot({ omitBackground: true }) };
  } finally {
    await page.close();
  }
}

/** An .ico file holding each PNG as its own entry (PNG entries are valid since Windows Vista). */
export function icoFile(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

/** Replaces exactly one match, so a change to the brand SVG fails loudly instead of drawing wrong. */
function replaceOnce(text, pattern, replacement) {
  const matches = text.match(new RegExp(pattern, "g")) ?? [];
  if (matches.length !== 1) {
    throw new Error(`Expected one ${pattern} in code60.svg, found ${matches.length}.`);
  }
  return text.replace(pattern, replacement);
}

// Let the original SVG center its outlines at their native aspect ratio. Extend
// the background to every edge of the square for desktop and browser icons.
// The brand mark stays flat; only the app icon gets the restrained depth of a
// macOS icon: a background that lightens toward the top, a soft highlight
// along the top edge, digits shaded from white to light gray, and a soft
// shadow under the digits.
const drawing = await readFile(new URL("../media/brand/code60.svg", import.meta.url), "utf8");
const raisedDrawing = replaceOnce(
  replaceOnce(drawing, /<rect [^>]*fill="#000000"[^>]*\/>/, ""),
  /<g fill="#FFFFFF"/,
  '<g fill="url(#digits)"',
);
const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" role="img" aria-label="Code60">
  <defs>
    <linearGradient id="background" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2b2b30"/>
      <stop offset="0.55" stop-color="#111113"/>
      <stop offset="1" stop-color="#000000"/>
    </linearGradient>
    <linearGradient id="highlight" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.1"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <!-- The digit outlines are drawn with a flipped Y axis, so this runs bottom to top. -->
    <linearGradient id="digits" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#dcdde2"/>
    </linearGradient>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="5" stdDeviation="6" flood-color="#000000" flood-opacity="0.7"/>
    </filter>
  </defs>
  <rect width="100%" height="100%" fill="url(#background)"/>
  <rect width="100%" height="56" fill="url(#highlight)"/>
  <rect width="100%" height="1.5" fill="#ffffff" fill-opacity="0.14"/>
  <g filter="url(#shadow)">
    ${raisedDrawing}
  </g>
</svg>
`;
const source = `data:image/svg+xml;base64,${Buffer.from(appIcon).toString("base64")}`;
const browser = await chromium.launch({ headless: true });
try {
  const [desktop, ...windows] = await Promise.all(
    [1024, ...ICO_SIZES].map((size) => render(browser, source, size)),
  );
  await Promise.all([
    writeFile(new URL("../packaging/icon.png", import.meta.url), desktop.png),
    writeFile(new URL("../packaging/icon.ico", import.meta.url), icoFile(windows)),
    writeFile(new URL("../src/renderer/favicon.svg", import.meta.url), appIcon),
    writeFile(new URL("../src/renderer/agent-logos/code60.svg", import.meta.url), drawing),
  ]);
} finally {
  await browser.close();
}
