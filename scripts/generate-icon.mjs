import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

/** Sizes Windows asks for: tray and title bar (16 to 32), taskbar and lists (48, 64), large views (256). */
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

/** The macOS menu bar icon: an 18 pt square with the digits about 16 pt wide. */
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

/** Extracts the single clipPath digit group so the tray icon uses the exact same "60" paths. */
function extractDigitGroup(svg) {
  const match = svg.match(/<clipPath id="code60-digits">([\s\S]*?)<\/clipPath>/);
  if (!match) {
    throw new Error('Expected <clipPath id="code60-digits"> in code60.svg.');
  }
  return match[1];
}

/** The macOS app icon grid (Big Sur and later), in pixels of the 1024 canvas. */
const CANVAS = 1024;
const TILE = 824;
const MARGIN = (CANVAS - TILE) / 2;

/**
 * The tile outline: a superellipse with exponent 5, the standard approximation of the continuous
 * corners of a macOS squircle icon.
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

const drawing = await readFile(new URL("../media/brand/code60.svg", import.meta.url), "utf8");
const lightDrawing = await readFile(
  new URL("../media/brand/code60-light.svg", import.meta.url),
  "utf8",
);
// Strip the flat circle from the inner drawing so the macOS squircle carries the Carbon Blue 100
// domed background while preserving the exact pastel "60" cutout geometry.
const cutoutDigitsOnly = drawing
  .replace(/<circle[^>]*\/>/, "")
  .replace(/^<svg /, `<svg x="${MARGIN}" y="${MARGIN}" width="${TILE}" height="${TILE}" `);
const tile = squirclePath(MARGIN, MARGIN, TILE);

const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" role="img" aria-label="Code60">
  <defs>
    <path id="tile-shape" d="${tile}"/>
    <clipPath id="tile"><use href="#tile-shape"/></clipPath>
    <!-- Carbon Blue 100 (#001141) base with a gentle convex 3D bulge. -->
    <radialGradient id="bulge-dome" cx="50%" cy="36%" r="68%" fx="50%" fy="28%">
      <stop offset="0%" stop-color="#14327a"/>
      <stop offset="38%" stop-color="#071e5c"/>
      <stop offset="72%" stop-color="#001141"/>
      <stop offset="100%" stop-color="#00071f"/>
    </radialGradient>
    <!-- Soft overhead specular sheen to reinforce the pillowed bulge. -->
    <radialGradient id="top-sheen" cx="50%" cy="16%" r="58%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.18"/>
      <stop offset="55%" stop-color="#ffffff" stop-opacity="0.04"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <!-- Subtle inner edge vignette and top rim highlight for 3D depth. -->
    <linearGradient id="rim-light" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.28"/>
      <stop offset="22%" stop-color="#ffffff" stop-opacity="0.04"/>
      <stop offset="78%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.35"/>
    </linearGradient>
    <filter id="tile-shadow" x="-10%" y="-10%" width="120%" height="125%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000000" flood-opacity="0.28"/>
    </filter>
    <filter id="digit-shadow" x="-10%" y="-10%" width="120%" height="130%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#000516" flood-opacity="0.55"/>
    </filter>
  </defs>
  <use href="#tile-shape" fill="url(#bulge-dome)" filter="url(#tile-shadow)"/>
  <g clip-path="url(#tile)">
    <use href="#tile-shape" fill="url(#top-sheen)"/>
    <use href="#tile-shape" fill="none" stroke="url(#rim-light)" stroke-width="6"/>
    <g filter="url(#digit-shadow)">
      ${cutoutDigitsOnly}
    </g>
  </g>
</svg>
`;

const digitPaths = extractDigitGroup(drawing);
const flatDigits = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><g fill="#000000">${digitPaths}</g></svg>`;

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
    writeFile(new URL("../src/renderer/favicon.svg", import.meta.url), drawing),
    writeFile(new URL("../src/renderer/agent-logos/code60.svg", import.meta.url), lightDrawing),
  ]);
} finally {
  await browser.close();
}
