// Holds the private-state writer lock at argv[2] until stdin ends, as a separate owner process
// would. Run with `node --import tsx`.
import { lockPrivateState } from "../../src/platform/private-state.js";

const root = process.argv[2];
if (!root) throw new Error("usage: hold-private-lock <root>");
const release = await lockPrivateState(root);
process.stdout.write("locked\n");
process.stdin.resume();
process.stdin.once("end", () => {
  void release().then(() => process.exit(0));
});
