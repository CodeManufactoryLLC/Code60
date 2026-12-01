import { hostPlatform } from "../platform/index.js";
import { startGateway } from "./server.js";

if (Number(process.versions.node.split(".")[0]) !== 24) {
  process.stderr.write("Code60 requires Node 24.\n");
  process.exitCode = 1;
} else {
  startGateway()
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
    .catch(() => {
      process.stderr.write(
        "Code60 backend could not start. Check Node 24, private storage and assets.\n",
      );
      process.exitCode = 1;
    });
}
