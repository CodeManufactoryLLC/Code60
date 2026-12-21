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

// Let the original SVG center its outlines at their native aspect ratio. Extend
// the black background to every edge of the square for desktop and browser icons.
const drawing = await readFile(new URL("../media/brand/code60.svg", import.meta.url), "utf8");
const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" role="img" aria-label="Code60">
  <rect width="100%" height="100%" fill="#000000"/>
  ${drawing}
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
