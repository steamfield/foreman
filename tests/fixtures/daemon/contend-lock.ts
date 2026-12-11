// One contender for the daemon lock. It warms takeLock on a scratch home, announces itself, and
// waits for the go file, which names the instant every contender calls takeLock on the shared
// home. Then it records whether it won. A winner holds the lock until its test kills it; a loser
// exits.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit, Layer, Scope } from "effect";
import { takeLock } from "../../../src/daemon/lock";

const [dataDir, gate] = process.argv.slice(2);
if (dataDir === undefined || gate === undefined)
  throw new Error("data directory and gate required");
const services = await Effect.runPromise(Layer.build(NodeServices.layer).pipe(Effect.scoped));
// takeLock is synchronous, so the race runs with no scheduler hop between the contenders.
const attempt = (home: string, scope: Scope.Closeable) =>
  Effect.runSync(takeLock(home).pipe(Scope.provide(scope), Effect.provide(services)));
// A cold first call takes far longer than the race window, so warm the path first.
const warm = Effect.runSync(Scope.make());
attempt(mkdtempSync(join(gate, "warm-")), warm);
Effect.runSync(Scope.close(warm, Exit.void));
writeFileSync(join(gate, `ready-${process.pid}`), "");
const go = join(gate, "go");
while (!existsSync(go)) await new Promise((resolve) => setTimeout(resolve, 5));
const at = Number(readFileSync(go, "utf8"));
const held = Effect.runSync(Scope.make());
// Bun closes a DatabaseSync it collects, releasing the lock, so keep the winner's scope reachable.
Object.assign(globalThis, { held });
while (Date.now() < at) {
  // Spin to the shared instant, so the contenders reach takeLock together.
}
const owned = attempt(dataDir, held);
appendFileSync(join(dataDir, "results"), owned ? "won\n" : "lost\n");
// The winner keeps its scope, and so the lock, open until the test kills it.
if (!owned) process.exit(0);
setInterval(() => {}, 60_000);
