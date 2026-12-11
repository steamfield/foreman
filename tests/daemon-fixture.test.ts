// The daemon fixture runs as a real Bun process, often detached by the daemon client. These tests
// pin that it never outlives the test that started it.
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { type Duration, Effect, FileSystem } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { takeLock } from "../src/daemon/lock";
import { bunExecutable, testTempRoot } from "./helpers/platform";

const entry = fileURLToPath(new URL("./fixtures/daemon/entry.ts", import.meta.url));
const orphaningParent = fileURLToPath(
  new URL("./fixtures/daemon/orphaning-parent.ts", import.meta.url),
);
const temp = Effect.fnUntraced(function* () {
  return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
    directory: testTempRoot(),
    prefix: "fm-",
  });
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
};
// A fixture's first start on a loaded Windows runner transpiles it and the daemon source, which
// has taken over 4 seconds. Allow what the real client allows a launch.
const COLD_START = "10 seconds";
// Each budget stays well under the fixture's 30 second idle limit, so only the exit under test
// can pass it.
const exitsWithin = (pid: number, budget: Duration.Input) =>
  Effect.gen(function* () {
    while (alive(pid)) yield* Effect.sleep(20);
  }).pipe(Effect.timeout(budget));
const spawnFixture = Effect.fnUntraced(function* (dataDir: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.spawn(
    ChildProcess.make(bunExecutable(), [entry, dataDir, "test"], {
      stdout: "ignore",
      stderr: "ignore",
      forceKillAfter: "1 second",
    }),
  );
});

describe("daemon fixture", () => {
  it.live("exits when another process holds the daemon lock", () =>
    Effect.gen(function* () {
      const dataDir = yield* temp();
      assert.isTrue(yield* takeLock(dataDir));
      const child = yield* spawnFixture(dataDir);
      // Measured from the spawn, so the budget includes the fixture's cold start.
      yield* exitsWithin(Number(child.pid), COLD_START);
      assert.isFalse(yield* (yield* FileSystem.FileSystem).exists(`${dataDir}/ready`));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  // Removes a directory while its daemon still has the SQLite owner file open.
  it.live.skipIf(process.platform === "win32")("exits when its data directory is removed", () =>
    Effect.gen(function* () {
      const root = yield* temp();
      const fs = yield* FileSystem.FileSystem;
      const dataDir = `${root}/data`;
      const child = yield* spawnFixture(dataDir);
      while (!(yield* fs.exists(`${dataDir}/ready`))) yield* Effect.sleep(20);
      yield* fs.remove(dataDir, { recursive: true });
      yield* exitsWithin(Number(child.pid), "5 seconds");
    }).pipe(Effect.timeout("10 seconds"), Effect.provide(NodeServices.layer)),
  );

  it.live("exits when the process that started it dies", () =>
    Effect.gen(function* () {
      const dataDir = yield* temp();
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const output = yield* spawner.string(
        ChildProcess.make(bunExecutable(), [orphaningParent, dataDir], { stderr: "inherit" }),
      );
      const pid = Number(output.trim());
      assert.isTrue(Number.isInteger(pid) && pid > 0, `orphaning parent printed ${output}`);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (alive(pid)) process.kill(pid, "SIGKILL");
        }),
      );
      yield* exitsWithin(pid, "5 seconds");
    }).pipe(Effect.timeout("25 seconds"), Effect.provide(NodeServices.layer)),
  );
});
