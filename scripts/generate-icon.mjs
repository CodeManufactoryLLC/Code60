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

/** Extracts the single digit group so the tray icon uses the exact same "60" paths. */
function extractDigitGroup(svg) {
  const match = svg.match(/<g id="code60-digits"[^>]*>([\s\S]*?)<\/g>/);
  if (!match) {
    throw new Error('Expected <g id="code60-digits"> in code60.svg.');
  }
  return match[0].replace(/fill="[^"]*"/, 'fill="#000000"');
}

const drawing = await readFile(new URL("../media/brand/code60.svg", import.meta.url), "utf8");
const lightDrawing = await readFile(
  new URL("../media/brand/code60-light.svg", import.meta.url),
  "utf8",
);

// Edition 02 brand: flat oxblood (#4A0404) full-bleed square with white DSEG7 Classic Bold "60",
// letting each platform mask round the corners cleanly without clipping the digits.
const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" role="img" aria-label="Code60">
  <rect width="100%" height="100%" fill="#4A0404"/>
  ${drawing}
</svg>
`;

const digitGroup = extractDigitGroup(drawing);
const flatDigits = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">${digitGroup}</svg>`;
const darkLogo = drawing.replace(
  /<rect[^>]*fill="#4A0404"[^>]*\/>/,
  '<rect x="0" y="0" width="400" height="400" rx="56" fill="none"/>',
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
    writeFile(new URL("../src/renderer/favicon.svg", import.meta.url), drawing),
    writeFile(new URL("../src/renderer/agent-logos/code60.svg", import.meta.url), lightDrawing),
    writeFile(new URL("../src/renderer/agent-logos/code60-dark.svg", import.meta.url), darkLogo),
  ]);
} finally {
  await browser.close();
}
