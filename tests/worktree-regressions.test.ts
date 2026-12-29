import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { symlink } from "node:fs/promises";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { buildDigest, renderDigest } from "../src/core/runs/digest";
import { createRun } from "../src/core/runs/store";
import { computeWorktreeFields } from "../src/core/runs/worktree";
import { RunRecord } from "../src/schemas/daemon";

const record = Schema.decodeUnknownSync(Schema.fromJsonString(RunRecord))(
  readFileSync(new URL("./fixtures/runs/run.json", import.meta.url), "utf8"),
);

/** A repository with `files` committed and a run started just after them. */
const setup = Effect.fnUntraced(function* (contract: string, files: readonly string[]) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const worktree = path.join(root, "repo");
  const git = (args: readonly string[], input?: string) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      { cwd: worktree, encoding: "utf8", input },
    );
  const write = Effect.fnUntraced(function* (file: string) {
    const target = path.join(worktree, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, "written\n");
    return target;
  });
  yield* fs.makeDirectory(worktree);
  git(["init", "-q"]);
  for (const file of files) yield* fs.utimes(yield* write(file), new Date(0), new Date(0));
  git(["add", "."]);
  git(["commit", "-qm", "initial"]);
  const runDir = yield* createRun(
    path.join(root, "data"),
    { ...record, group: worktree, worktree },
    contract,
  );
  yield* fs.utimes(path.join(runDir, "start-mark"), new Date(1000), new Date(1000));
  /** Stages paths in the index only, so thousands of rows need no files on disk. */
  const stage = (names: readonly string[]) => {
    const blob = git(["rev-parse", `HEAD:${files[0]}`]).trim();
    git(
      ["update-index", "--index-info"],
      names.map((name) => `100644 ${blob}\t${name}\n`).join(""),
    );
  };
  return { fs, path, root, worktree, runDir, git, write, stage };
});

it.effect("finds an out-of-scope path that sorts after more than one MiB of allowed changes", () =>
  Effect.gen(function* () {
    const { worktree, runDir, stage } = yield* setup("- May change: `allowed/`\n", ["seed.txt"]);
    const allowed = Array.from(
      { length: 8000 },
      (_, i) => `allowed/${String(i).padStart(5, "0")}-${"x".repeat(125)}`,
    );
    stage([...allowed, "stray.txt"]);
    const fields = yield* computeWorktreeFields(worktree, runDir);
    expect(fields.outsideMayChange).toEqual(["stray.txt"]);
    expect(fields.newInGitStatus).not.toContain("AD stray.txt");
    expect(fields.worktreeTotals).toEqual({
      filesWritten: 0,
      newInGitStatus: 8001,
      outsideMayChange: 1,
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

// Windows limits a path to 260 characters, so filling the list there would take far more files.
it.effect.skipIf(process.platform === "win32")(
  "keeps the first MiB of written paths in UTF-8 bytes and counts the rest in each output",
  () =>
    Effect.gen(function* () {
      const { fs, path, worktree, runDir, write } = yield* setup("- May change: `none.txt`\n", [
        "seed.txt",
      ]);
      // Two 200-byte directories and a 109-byte name: 512 bytes a line with its line break.
      const directory = Array.from({ length: 2 }, () => `${"漢".repeat(66)}xx`).join("/");
      const names = Array.from(
        { length: 2100 },
        (_, i) => `${directory}/${String(i).padStart(4, "0")}${"x".repeat(105)}`,
      );
      yield* write(names[0] ?? "");
      for (const name of names.slice(1))
        yield* fs.writeFileString(path.join(worktree, name), "written\n");
      const fields = yield* computeWorktreeFields(worktree, runDir);
      expect(fields.filesWritten).toEqual(names.slice(0, 2048));
      expect(fields.worktreeTotals).toEqual({
        filesWritten: 2100,
        newInGitStatus: 2100,
        outsideMayChange: 2100,
      });
      const digest = buildDigest(record, [], [], runDir, Date.now(), fields);
      expect(digest.warnings).toContain(
        "files written: 52 of 2100 entries omitted because the list exceeds 1 MiB",
      );
      // One per list: Git's quoting makes the two status lists longer still.
      expect(digest.warnings).toHaveLength(3);
      expect(renderDigest(digest).match(/… 2050 more/g)).toHaveLength(3);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("does not report a tracked path now reached through a linked directory", () =>
  Effect.gen(function* () {
    const { fs, path, root, worktree, runDir } = yield* setup("no scope\n", [
      "moved/deep/file.txt",
      "kept/deep/file.txt",
    ]);
    const outside = path.join(root, "outside");
    yield* fs.makeDirectory(path.join(outside, "deep"), { recursive: true });
    yield* fs.writeFileString(path.join(outside, "deep", "file.txt"), "outside\n");
    yield* fs.writeFileString(path.join(worktree, "kept", "deep", "file.txt"), "changed\n");
    yield* fs.remove(path.join(worktree, "moved"), { recursive: true });
    // A junction on Windows, which needs no privilege; POSIX ignores the type.
    yield* Effect.promise(() => symlink(outside, path.join(worktree, "moved"), "junction"));
    expect((yield* computeWorktreeFields(worktree, runDir)).filesWritten).toEqual([
      "kept/deep/file.txt",
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps early written paths visible in truncated scope reports regardless of status code",
  () =>
    Effect.gen(function* () {
      const { worktree, runDir, stage, write, git } = yield* setup("- May change: `seed.txt`\n", [
        "seed.txt",
      ]);
      stage(Array.from({ length: 8000 }, (_, i) => `z/${i}-${"x".repeat(130)}`));
      git(["commit", "-qm", "tracked paths absent from the worktree"]);
      yield* write("a.txt");
      yield* write("zz.txt");
      const fields = yield* computeWorktreeFields(worktree, runDir);
      expect(fields.filesWritten).toEqual(["a.txt", "zz.txt"]);
      expect(fields.outsideMayChange?.slice(0, 2)).toEqual(["a.txt", "zz.txt"]);
      expect(fields.worktreeTotals?.outsideMayChange).toBe(8002);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("preserves a leading byte order mark in a file name", () =>
  Effect.gen(function* () {
    const { worktree, runDir, write } = yield* setup("no scope\n", ["seed.txt"]);
    yield* write("\uFEFFreport.txt");
    expect((yield* computeWorktreeFields(worktree, runDir)).filesWritten).toEqual([
      "\uFEFFreport.txt",
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("lists a conflicted file once", () =>
  Effect.gen(function* () {
    const { worktree, runDir, git, write } = yield* setup("no scope\n", ["conflict.txt"]);
    const blob = git(["rev-parse", "HEAD:conflict.txt"]).trim();
    git(
      ["update-index", "--index-info"],
      [
        `0 ${"0".repeat(40)}\tconflict.txt`,
        ...[1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tconflict.txt`),
        "",
      ].join("\n"),
    );
    yield* write("conflict.txt");
    expect((yield* computeWorktreeFields(worktree, runDir)).filesWritten).toEqual(["conflict.txt"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("leaves files inside a nested repository to that repository", () =>
  Effect.gen(function* () {
    const { path, worktree, runDir, git, write } = yield* setup("no scope\n", ["seed.txt"]);
    yield* write("nested/inner.txt");
    const nested = path.join(worktree, "nested");
    git(["init", "-q", nested]);
    git(["-C", nested, "add", "."]);
    git(["-C", nested, "commit", "-qm", "nested"]);
    yield* write("visible.txt");
    expect((yield* computeWorktreeFields(worktree, runDir)).filesWritten).toEqual(["visible.txt"]);
    git(["update-index", "--add", "nested"]);
    expect((yield* computeWorktreeFields(worktree, runDir)).filesWritten).toEqual(["visible.txt"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

// Windows has no permission bits, and root reads any directory.
it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "fails when a directory that may hold writes can't be read",
  () =>
    Effect.gen(function* () {
      const { fs, path, worktree, runDir, write } = yield* setup("no scope\n", ["seed.txt"]);
      yield* write("locked/hidden.txt");
      const locked = path.join(worktree, "locked");
      yield* Effect.acquireRelease(fs.chmod(locked, 0), () =>
        fs.chmod(locked, 0o755).pipe(Effect.orDie),
      );
      expect(yield* Effect.flip(computeWorktreeFields(worktree, runDir))).toMatchObject({
        reason: { _tag: "PermissionDenied", pathOrDescriptor: locked },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);
