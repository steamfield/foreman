// Starts the daemon fixture in its own process group, waits for it to become ready, prints its
// pid and exits, leaving the fixture orphaned the way a crashed test run would.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [dataDir] = process.argv.slice(2);
if (dataDir === undefined) throw new Error("data directory required");
const child = spawn(
  process.execPath,
  [fileURLToPath(new URL("./entry.ts", import.meta.url)), dataDir, "test"],
  { detached: true, stdio: "ignore" },
);
child.unref();
// A cold start of the fixture on a loaded Windows runner has taken over 4 seconds. Allow what the
// real client allows a launch.
const deadline = Date.now() + 10_000;
const poll = setInterval(() => {
  if (existsSync(`${dataDir}/ready`)) {
    clearInterval(poll);
    process.stdout.write(`${child.pid}\n`);
  } else if (Date.now() > deadline) {
    clearInterval(poll);
    child.kill("SIGKILL");
    throw new Error(`fixture in ${dataDir} was not ready within 10 seconds`);
  }
}, 20);
