import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const styleNonce = randomBytes(24).toString("base64");
// The page compares this with its backend's version when it connects (src/renderer/page-version.ts).
const { version } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as {
  version: string;
};

export default defineConfig(({ command }) => ({
  // The dev fixture shares node_modules with the checkout. Each source tree needs its own optimized modules.
  cacheDir: fileURLToPath(new URL("./test-results/dev/vite-cache", import.meta.url)),
  define: { __CODE60_VERSION__: JSON.stringify(version) },
  html: { cspNonce: styleNonce },
  plugins: [
    react(),
    {
      // The fonts are bundled with the app, so they load at once: wait for them instead of
      // painting a fallback face first and reflowing when they arrive. font-display: block is
      // accepted for bundled fonts only (here, @fontsource); a font fetched over the network
      // could hide text for seconds and must keep swap.
      name: "bundled-font-display",
      enforce: "pre",
      transform(code, id) {
        if (/[\\/]@fontsource[\\/].+\.css$/.test(id))
          return code.replaceAll(/font-display:\s*swap/g, "font-display: block");
      },
    },
    {
      name: "monaco-csp-styles",
      transformIndexHtml(html, { bundle }) {
        // A Desktop link may need a new email login for HTTP requests made
        // after pairing. Load the first workspace's deferred module graph
        // alongside the page, keeping other deployments lazy.
        if (bundle) {
          const startup = new Set<string>();
          const visit = (name: string) => {
            const chunk = bundle[name];
            if (chunk?.type !== "chunk" || chunk.isEntry || startup.has(name)) return;
            startup.add(name);
            for (const css of chunk.viteMetadata?.importedCss ?? []) startup.add(css);
            for (const dependency of chunk.imports) visit(dependency);
          };
          for (const file of Object.values(bundle)) {
            if (
              file.type === "chunk" &&
              ["carbon-chat-history", "monaco-sash", "host-picker"].includes(file.name)
            )
              visit(file.fileName);
          }
          const paths = [...startup].map(encodeURI).join(" ");
          html = html.replace(
            'src="./desktop-link.js"',
            `src="./desktop-link.js" data-workspace="${paths}"`,
          );
        }
        if (command === "serve") {
          html = html.replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:*");
          html = html.replace("script-src 'self'", `script-src 'self' 'nonce-${styleNonce}'`);
        }
        return html.replace("style-src 'self'", `style-src 'self' 'nonce-${styleNonce}'`);
      },
      transform(code, id) {
        if (id.includes("monaco-editor/esm/") && id.endsWith(".js")) {
          return code.replaceAll(
            "document.createElement('style')",
            `(Object.assign(document.createElement('style'), { nonce: ${JSON.stringify(styleNonce)} }))`,
          );
        }
        if ((id.includes("@xterm/xterm") || id.includes("@xterm_xterm")) && /\.[cm]?js/.test(id)) {
          return code.replace(
            /([A-Za-z0-9_$.]+)\.createElement\((["'])style\2\)/g,
            `(Object.assign($1.createElement($2style$2), { nonce: ${JSON.stringify(styleNonce)} }))`,
          );
        }
      },
    },
  ],
  root: fileURLToPath(new URL("./src/renderer", import.meta.url)),
  server: {
    hmr: {
      host: "127.0.0.1",
      ...(process.env.CODE60_VITE_PORT ? { clientPort: Number(process.env.CODE60_VITE_PORT) } : {}),
    },
  },
  base: "./",
  build: {
    outDir: fileURLToPath(new URL("./dist/renderer", import.meta.url)),
    emptyOutDir: true,
    // The Content Security Policy allows fonts and images only from the app, not data: URLs.
    assetsInlineLimit: 0,
  },
}));
