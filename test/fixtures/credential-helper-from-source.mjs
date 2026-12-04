// Runs the real credential helper (src/platform/credential-helper.ts) from source, as the built
// one runs from dist, by registering tsx before loading it.
import { register } from "tsx/esm/api";

register();
await import("../../src/platform/credential-helper.ts");
