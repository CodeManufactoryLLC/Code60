// Loads IBM Plex Sans from public/fonts (copied there by render.mjs) before any frame renders.
import { continueRender, delayRender, staticFile } from "remotion";

const faces: [string, string][] = [
  ["400", "IBMPlexSans-Regular.woff2"],
  ["500", "IBMPlexSans-Medium.woff2"],
  ["600", "IBMPlexSans-SemiBold.woff2"],
];

const handle = delayRender("Loading IBM Plex Sans");
Promise.all(
  faces.map(async ([weight, file]) => {
    const face = new FontFace("IBM Plex Sans", `url(${staticFile(`fonts/${file}`)})`, { weight });
    document.fonts.add(await face.load());
  }),
)
  .then(() => continueRender(handle))
  .catch((error) => {
    throw error;
  });
