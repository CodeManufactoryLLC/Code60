// Stands in for `code60-host.exe run <owner-pid> <program> [args...]` on any operating system: it
// runs the program with this process's standard handles, exits with its exit code, and takes the
// program down with it when it is stopped, as the helper's Job Object does.
import { spawn } from "node:child_process";

const [, , operation, , program, ...args] = process.argv;
if (operation !== "run" || !program) process.exit(2);
const child = spawn(program, args, { stdio: "inherit" });
child.once("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    child.kill("SIGKILL");
    process.exit(1);
  });
