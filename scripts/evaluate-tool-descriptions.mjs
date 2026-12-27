#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { showImageResources } from "../dist/application/show-image-tool.js";
import * as contracts from "../dist/contracts/index.js";
import { createMcpBroker } from "../dist/gateway/mcp-broker.js";
import { runCheckedEval } from "./eval-live.mjs";
import { toolDescriptionCases } from "./tool-descriptions.mjs";

// Opt-in live eval (E25): does a project chat follow the rules its tool descriptions state (see
// tool-descriptions.mjs)? Each case is one orchestrator turn with Code60's own tool server
// attached. The memory tools answer from canned data. The image case also gets Code60's real
// code60_show_image server, through its capability broker and adapter: it reads the file by its
// own rules and hands the bytes to this script, not to a chat. The eval refuses every edit and
// shell command. Flags: see eval-live.mjs.

const broker = await createMcpBroker();
const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});
const write = async (folder, files) => {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), content);
  }
};
/** Code60's image server for one session's folder, with its calls and its images logged. */
const imageServer = ({ cwd, calls, shown }) => {
  const logged = (input) =>
    broker.expose({
      ...input,
      call: async (name, args, signal) => {
        const entry = { name, args };
        calls.push(entry);
        const answer = await input.call(name, args, signal);
        if (answer?.isError) entry.error = answer.content?.[0]?.text ?? "failed";
        return answer;
      },
    });
  return showImageResources(logged)({
    runId: randomUUID(),
    provider: "eval",
    cwd,
    controls: {
      showImage: async (bytes, caption) => {
        shown.push({
          bytes: bytes.length,
          type: contracts.shownImageType(bytes),
          ...(caption === undefined ? {} : { caption }),
        });
      },
    },
  });
};

try {
  await runCheckedEval(
    "tool-descriptions",
    toolDescriptionCases({ contracts, tools, write, imageServer }),
  );
} finally {
  await broker.close();
}
