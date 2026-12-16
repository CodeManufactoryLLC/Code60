import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Versions } from "../bridge/index.js";
import { AboutSection } from "./about-section.js";
import type { PageAction } from "./content-page-header.js";

const versions: Versions = {
  code60: "0.2.1",
  databaseSchema: 5,
  runRecordFormat: 1,
  acpProtocol: 1,
  mcpProtocol: "2025-03-26",
  electron: null,
  chromium: null,
  node: "24.22.0",
  embeddingModel: {
    id: "jinaai/jina-embeddings-v2-base-code",
    revision: "516f4baf13dec4ddddda8631e019b5737c8bc250",
    dimensions: 768,
    dtype: "q8",
  },
  onnxRuntime: { name: "onnxruntime-node", version: "1.30.0", execution: "CPU, offline sidecar" },
};

const captured = vi.hoisted(() => ({ actions: [] as readonly PageAction[] }));
vi.mock("./settings-layout.js", async (original) => {
  const actual = await original<typeof import("./settings-layout.js")>();
  return {
    ...actual,
    SettingsHeader: (props: Parameters<typeof actual.SettingsHeader>[0]) => {
      captured.actions = props.actions ?? [];
      return createElement(actual.SettingsHeader, props);
    },
  };
});

it("shows only the headline versions", () => {
  const html = renderToStaticMarkup(<AboutSection versions={versions} />);
  expect(html).toContain("<dt>Code60</dt><dd>0.2.1</dd>");
  expect(html).toContain("<dt>Node.js</dt><dd>24.22.0</dd>");
  expect(html).not.toContain("Embedding");
  expect(html).not.toContain("ONNX");
});

it("handles older snapshots, absent runtime metadata and unavailable versions", () => {
  const missing = renderToStaticMarkup(<AboutSection versions={undefined} />);
  expect(missing).toContain("cds--menu-button__container");
  expect(missing).toContain(">Actions<");
  expect(missing).not.toContain('aria-label="Copy version info"');
  expect(missing).not.toContain("<dt>");
  expect(captured.actions).toMatchObject([{ label: "Copy version info", disabled: true }]);
});
