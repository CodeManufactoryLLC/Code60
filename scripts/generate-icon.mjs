import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

/** Sizes Windows asks for: tray and title bar (16 to 32), taskbar and lists (48, 64), large views (256). */
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

/** The macOS menu bar icon: an 18 pt square with the digits about 16 pt wide, like the old icon. */
const TRAY = 18;
const TRAY_DIGITS = 16;

/**
 * The menu bar icon as a macOS template image at one scale, as PNG bytes: the digits alone in
 * black on transparent, which macOS recolors for light and dark menu bars.
 */
async function renderTemplate(browser, digits, scale) {
  const page = await browser.newPage({
    viewport: { width: TRAY, height: TRAY },
    deviceScaleFactor: scale,
  });
  try {
    await page.setContent(`<style>body{margin:0}svg{display:block}</style>${digits}`);
    await page.locator("svg").evaluate(
      (svg, { size, width }) => {
        const box = svg.getBBox();
        const side = (box.width * size) / width;
        const x = box.x - (side - box.width) / 2;
        const y = box.y + box.height / 2 - side / 2;
        svg.setAttribute("viewBox", `${x} ${y} ${side} ${side}`);
        svg.setAttribute("width", String(size));
        svg.setAttribute("height", String(size));
      },
      { size: TRAY, width: TRAY_DIGITS },
    );
    return await page.screenshot({ omitBackground: true });
  } finally {
    await page.close();
  }
}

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

/** The macOS app icon grid (Big Sur and later), in pixels of the 1024 canvas. */
const CANVAS = 1024;
const TILE = 824;
const MARGIN = (CANVAS - TILE) / 2;

/**
 * The tile outline: a superellipse with exponent 5, the usual stand-in for the continuous
 * corners of a macOS icon. Its corners cut in about as far as a 185 px corner radius would
 * (53 px against 54 px along the diagonal), but the curve eases into the straight edges.
 */
function squirclePath(left, top, size, exponent = 5, steps = 256) {
  const half = size / 2;
  const points = Array.from({ length: steps }, (_, index) => {
    const angle = (2 * Math.PI * index) / steps;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const x = left + half + half * Math.sign(cos) * Math.abs(cos) ** (2 / exponent);
    const y = top + half + half * Math.sign(sin) * Math.abs(sin) ** (2 / exponent);
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  });
  return `M${points.join("L")}Z`;
}

// Put the mark on the standard macOS tile, transparent outside it, with the margin
// left for the tile's shadow. The original SVG centers its outlines in the tile at
// their native aspect ratio, so the digits keep the proportion to the tile they had
// to the old full-bleed square. The brand mark stays flat; only the app icon gets
// the restrained depth of a macOS icon: a background that lightens toward the top,
// a soft highlight along the top edge, digits shaded from white to light gray, a
// soft shadow under the digits and another under the tile.
const drawing = await readFile(new URL("../media/brand/code60.svg", import.meta.url), "utf8");
const blackBackground = /<rect [^>]*fill="#000000"[^>]*\/>/;
const raisedDrawing = [
  [blackBackground, ""],
  [/<svg /, `<svg x="${MARGIN}" y="${MARGIN}" width="${TILE}" height="${TILE}" `],
  [/<g fill="#FFFFFF"/, '<g fill="url(#digits)"'],
].reduce((text, [pattern, replacement]) => replaceOnce(text, pattern, replacement), drawing);
const tile = squirclePath(MARGIN, MARGIN, TILE);
const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" role="img" aria-label="Code60">
  <defs>
    <path id="tile-shape" d="${tile}"/>
    <clipPath id="tile"><use href="#tile-shape"/></clipPath>
    <linearGradient id="background" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2b2b30"/>
      <stop offset="0.55" stop-color="#111113"/>
      <stop offset="1" stop-color="#000000"/>
    </linearGradient>
    <linearGradient id="highlight" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.1"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.16"/>
      <stop offset="0.2" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <!-- The digit outlines are drawn with a flipped Y axis, so this runs bottom to top. -->
    <linearGradient id="digits" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#dcdde2"/>
    </linearGradient>
    <filter id="tile-shadow" x="-10%" y="-10%" width="120%" height="125%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000000" flood-opacity="0.3"/>
    </filter>
    <filter id="digit-shadow" x="-10%" y="-10%" width="120%" height="130%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000000" flood-opacity="0.7"/>
    </filter>
  </defs>
  <use href="#tile-shape" fill="url(#background)" filter="url(#tile-shadow)"/>
  <g clip-path="url(#tile)">
    <rect x="${MARGIN}" y="${MARGIN}" width="${TILE}" height="115" fill="url(#highlight)"/>
    <use href="#tile-shape" fill="none" stroke="url(#rim)" stroke-width="5"/>
    <g filter="url(#digit-shadow)">
      ${raisedDrawing}
    </g>
  </g>
</svg>
`;
const flatDigits = replaceOnce(
  replaceOnce(drawing, blackBackground, ""),
  /<g fill="#FFFFFF"/,
  '<g fill="#000000"',
);
const source = `data:image/svg+xml;base64,${Buffer.from(appIcon).toString("base64")}`;
const browser = await chromium.launch({ headless: true });
try {
  const [desktop, ...windows] = await Promise.all(
    [1024, ...ICO_SIZES].map((size) => render(browser, source, size)),
  );
  const [tray, tray2x] = await Promise.all(
    [1, 2].map((scale) => renderTemplate(browser, flatDigits, scale)),
  );
  await Promise.all([
    writeFile(new URL("../packaging/trayTemplate.png", import.meta.url), tray),
    writeFile(new URL("../packaging/trayTemplate@2x.png", import.meta.url), tray2x),
    writeFile(new URL("../packaging/icon.png", import.meta.url), desktop.png),
    writeFile(new URL("../packaging/icon.ico", import.meta.url), icoFile(windows)),
    writeFile(new URL("../src/renderer/favicon.svg", import.meta.url), appIcon),
    writeFile(new URL("../src/renderer/agent-logos/code60.svg", import.meta.url), drawing),
  ]);
} finally {
  await browser.close();
}
