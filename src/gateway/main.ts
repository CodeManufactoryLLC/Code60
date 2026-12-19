import { adoptDesktopPath } from "../application/index.js";
import { diagnosticMessage, hostPlatform } from "../platform/index.js";
import { startGateway } from "./server.js";

if (Number(process.versions.node.split(".")[0]) !== 24) {
  process.stderr.write("Code60 requires Node 24.\n");
  process.exitCode = 1;
} else {
  // The desktop shell starts this process with the PATH Finder or the Dock gave it, which holds
  // only the system directories. Recover the account's PATH before anything can launch an agent,
  // and keep agent launches and provider detection on the same, refreshed PATH afterwards.
  adoptDesktopPath(process.env)
    .then(() =>
      startGateway({ refreshPath: (signal) => adoptDesktopPath(process.env, { signal }) }),
    )
    .then((gateway) => {
      const stop = () => {
        void gateway.stop().then(
          () => {
            process.exitCode = 0;
          },
          () => {
            process.stderr.write("Backend cleanup could not finish. Ownership was retained.\n");
            process.exitCode = 1;
          },
        );
      };
      const unsubscribe = hostPlatform().onTerminationRequest(() => {
        unsubscribe();
        stop();
      });
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `Code60 backend could not start. Check Node 24, private storage and assets. ${startupFailure(error)}\n`,
      );
      process.exitCode = 1;
    });
}

/** One redacted, bounded line naming why startup failed, with the system error code if any. */
function startupFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const detail = diagnosticMessage(error, 512).replace(/\s+/g, " ").trim();
  return `(${[typeof code === "string" ? code : "", detail].filter(Boolean).join(": ") || "no detail"})`;
}
