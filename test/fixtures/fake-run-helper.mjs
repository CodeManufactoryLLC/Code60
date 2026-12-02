// Stands in for `code60-host.exe run <owner-pid> <program> [args...]` on any operating system: it
// runs the program with this process's standard handles, exits with its exit code, and takes the
// program down with it when its control channel (file descriptor 3) closes or it is stopped, as
// the helper's Job Object does. It exits only once the program is gone.
import { spawn } from "node:child_process";
import { Socket } from "node:net";

const [, , operation, , program, ...args] = process.argv;
if (operation !== "run" || !program) process.exit(2);
const child = spawn(program, args, { stdio: ["inherit", "inherit", "inherit"] });
child.once("exit", (code) => process.exit(code ?? 1));
const control = new Socket({ fd: 3, readable: true, writable: false });
control.on("error", () => {});
control.on("close", () => {
  child.removeAllListeners("exit");
  child.once("exit", () => process.exit(1));
  child.kill("SIGKILL");
});
control.resume();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    child.kill("SIGKILL");
    process.exit(1);
  });
