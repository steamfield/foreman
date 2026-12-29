import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { commandRecords, commandResult } from "../src/core/process";

it.live("keeps every hash in a read-only snapshot listing larger than one MiB", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${cwd}/first`, "one");
    yield* fs.writeFileString(`${cwd}/last`, "two");
    const hash = (name: string) =>
      commandResult(ChildProcess.make("git", ["hash-object", name], { cwd }));
    const first = (yield* hash("first")).stdout.trim();
    const last = (yield* hash("last")).stdout.trim();
    // Git emits a hash for every input line, so two files suffice for a large snapshot.
    const stdin = Stream.make(new TextEncoder().encode(`${"first\n".repeat(26000)}last\n`));
    const listing = yield* commandRecords(
      ChildProcess.make("git", ["hash-object", "--stdin-paths"], { cwd, stdin }),
      "\n",
    );
    expect(listing).toEqual({ code: 0, stderr: "", records: [...Array(26000).fill(first), last] });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("complete command output refuses overflow instead of returning partial data", () =>
  Effect.gen(function* () {
    const result = yield* commandResult(
      ChildProcess.make(process.execPath, ["-e", "process.stdout.write('x'.repeat(1048577))"]),
    ).pipe(Effect.result);
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure")
      expect(result.failure).toMatchObject({
        detail: expect.stringContaining("output exceeded 1048576 bytes"),
      });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("tail capture bounds both pipes, keeps their ends and reports truncation", () =>
  Effect.gen(function* () {
    const result = yield* commandResult(
      ChildProcess.make(process.execPath, [
        "-e",
        "process.stdout.write('x'.repeat(2000000)+'OUT'); process.stderr.write('y'.repeat(2000000)+'ERR'); process.exitCode=23",
      ]),
      { output: "tail", maxOutputBytes: 4096 },
    );
    expect(result.code).toBe(23);
    expect(result.stdout.endsWith("OUT")).toBe(true);
    expect(result.stderr.endsWith("ERR")).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(4096);
    expect(result.stderr.length).toBeLessThanOrEqual(4096);
    expect(result.truncated).toEqual({ stdout: true, stderr: true });
    expect(result.overflowNote).toContain("4096 bytes");
  }).pipe(Effect.provide(NodeServices.layer)),
);
