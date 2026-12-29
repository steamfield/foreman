import { Effect, FileSystem, Glob, Option, Path, type PlatformError } from "effect";
import { ChildProcess, type ChildProcessSpawner, CommandLine } from "effect/process";
import { type PermissionDenied, WorktreeInvalid } from "../../errors";
import type { Digest } from "../../schemas/daemon";
import { commandRecords, diagnosticTail } from "../process";

export type WorktreeFields = Pick<
  Digest,
  "filesWritten" | "newInGitStatus" | "outsideMayChange" | "worktreeTotals"
>;

/** The most UTF-8 bytes, counting one line break per entry, that each reported list may hold. */
const listByteLimit = 1_048_576;

export const gitStatusCommand = (worktree: string) =>
  ChildProcess.make(
    "git",
    ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"],
    {
      cwd: worktree,
    },
  );

const listing = Effect.fn("runs.listing")(function* (
  command: ChildProcess.StandardCommand,
  separator: "\n" | "\0",
) {
  const { records, stderr, code } = yield* commandRecords(command, separator);
  if (code !== 0)
    return yield* new WorktreeInvalid({
      detail: `${CommandLine.display([command.command, ...command.args])} exited ${code} in ${command.options.cwd}:\n${diagnosticTail(records.join("\n"))}\n${diagnosticTail(stderr)}\nPlease inspect the ${command.command === "git" ? "Git" : "command"} output and resolve the reported issue before retrying.`,
    });
  return { records, stderr };
});

const sortedLines = (lines: readonly string[]) => lines.filter((line) => line !== "").sort();

/**
 * Every sorted Git status row, including those beyond the digest limit.
 * @throws {PermissionDenied} When the caller cannot run Git.
 * @throws {WorktreeInvalid} When Git fails or its output cannot be read.
 */
export const readGitStatus = Effect.fn("runs.readGitStatus")(function* (worktree: string) {
  return sortedLines((yield* listing(gitStatusCommand(worktree), "\n")).records);
});

const prunedNames = [
  ".git",
  "node_modules",
  "dist",
  "coverage",
  "logs",
  ".dev",
  "*.tsbuildinfo",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "target",
  ".next",
  ".turbo",
  "build",
];

const pruned = prunedNames.map((name) => Glob.make(name, { dot: true }));

const isPruned = (name: string) => pruned.some((pattern) => Glob.match(pattern, name));

/**
 * Tracked and unignored untracked paths, "/"-separated and relative to `worktree`. Submodules and
 * nested repositories appear as one entry, never as the files inside them. Fails with the
 * filesystem's error when Git had to skip a directory it couldn't open.
 */
const gitVisiblePaths = Effect.fnUntraced(function* (worktree: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { records, stderr } = yield* listing(
    ChildProcess.make("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
      cwd: worktree,
      env: { LC_ALL: "C" },
      extendEnv: true,
    }),
    "\0",
  );
  // Git only warns about these and exits 0, so reading them again recovers the actual error.
  for (const [, directory = ""] of stderr.matchAll(
    /^warning: could not open directory '(.*?)\/?': /gm,
  )) {
    if (directory.split("/").some(isPruned)) continue;
    yield* fs
      .readDirectory(path.join(worktree, directory))
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
  }
  // An unmerged path is listed once per index stage.
  return new Set(records);
});

/**
 * Regular files Git tracks or would add under `worktree`, modified after `mark`, as "/"-separated
 * relative paths. Skips the pruned names at any depth and anything reached through a symbolic
 * link. Times compare in milliseconds.
 */
const filesNewerThan = Effect.fnUntraced(function* (worktree: string, mark: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const markTime = (yield* fs.stat(mark)).mtime;
  if (Option.isNone(markTime))
    return yield* new WorktreeInvalid({
      detail: `The filesystem reports no modification time for ${mark}, so changed files can't be listed. Move FOREMAN_HOME to a local filesystem and retry.`,
    });
  const since = markTime.value.getTime();
  // The delegate may delete files while this runs; an entry that is gone was not written.
  const inspect = (relative: string) =>
    fs
      .lstat(path.join(worktree, relative))
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
  const directories = new Map<string, boolean>();
  // A tracked path can sit below a directory since replaced by a link or a file, so each
  // ancestor is checked from the top before anything beneath it is read.
  const reachable = Effect.fnUntraced(function* (names: readonly string[]) {
    let relative = "";
    for (const name of names) {
      relative = relative === "" ? name : `${relative}/${name}`;
      let eligible = directories.get(relative);
      if (eligible === undefined) {
        eligible = !isPruned(name) && (yield* inspect(relative))?.type === "Directory";
        directories.set(relative, eligible);
      }
      if (!eligible) return false;
    }
    return true;
  });
  const found: string[] = [];
  for (const file of yield* gitVisiblePaths(worktree)) {
    const names = file.split("/");
    const name = names.pop() ?? "";
    // Git ends a nested repository's entry with a slash, leaving no file name.
    if (name === "" || isPruned(name) || !(yield* reachable(names))) continue;
    const info = yield* inspect(file);
    if (info?.type === "File" && Option.exists(info.mtime, (mtime) => mtime.getTime() > since))
      found.push(file);
  }
  return found;
});

/** The longest run of whole leading entries that fits the byte limit. */
function boundedList(entries: readonly string[]): readonly string[] {
  const encoder = new TextEncoder();
  let bytes = 0;
  const end = entries.findIndex((entry) => {
    bytes += encoder.encode(entry).length + 1;
    return bytes > listByteLimit;
  });
  return end === -1 ? entries : entries.slice(0, end);
}

function boundedFields(
  filesWritten: readonly string[],
  newInGitStatus: readonly string[],
  outsideMayChange: readonly string[] | null,
): WorktreeFields {
  const fields = {
    filesWritten: boundedList(filesWritten),
    newInGitStatus: boundedList(newInGitStatus),
    outsideMayChange: outsideMayChange === null ? null : boundedList(outsideMayChange),
  };
  if (outsideMayChange && fields.outsideMayChange?.length !== outsideMayChange.length) {
    // Keep scope markers for the written paths in the monitor preview, even when
    // earlier deletions or pre-existing changes would fill the whole list.
    const written = new Map(fields.filesWritten.map((file, index) => [file, index]));
    const rank = (file: string) => written.get(file) ?? written.size;
    fields.outsideMayChange = boundedList([...outsideMayChange].sort((a, b) => rank(a) - rank(b)));
  }
  const truncated =
    fields.filesWritten.length < filesWritten.length ||
    fields.newInGitStatus.length < newInGitStatus.length ||
    (fields.outsideMayChange?.length ?? 0) < (outsideMayChange?.length ?? 0);
  if (!truncated) return fields;
  return {
    ...fields,
    worktreeTotals: {
      filesWritten: filesWritten.length,
      newInGitStatus: newInGitStatus.length,
      outsideMayChange: outsideMayChange?.length ?? null,
    },
  };
}

export function allowedPaths(contract: string): readonly string[] {
  const section: string[] = [];
  let inside = false;
  for (const line of contract.split(/\r?\n/)) {
    if (line.startsWith("- May change:")) inside = true;
    else if (line === "" || line.startsWith("- ")) inside = false;
    if (inside) section.push(line);
  }
  return [...section.join("\n").matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? "");
}

/** Tests whether a path matches one May change entry. */
export function covers(path: string, entry: string): boolean {
  if (entry.endsWith("/")) return path.startsWith(entry) || path.includes(`/${entry}`);
  if (entry.includes("*"))
    return Glob.match(Glob.make(`**/${entry.replace(/^(?:\.\/)+/, "")}`, { dot: true }), path);
  return path === entry || path.endsWith(`/${entry}`);
}

/**
 * What changed in `worktree` since the run in `runDir` started. Each list stops at 1 MiB of whole
 * entries; `worktreeTotals` then carries the full counts and is absent otherwise.
 * @throws {PermissionDenied} When the caller cannot run Git.
 * @throws {WorktreeInvalid} When Git fails or the start marker has no timestamp.
 * @throws {PlatformError} When run files or the worktree cannot be read.
 */
export const computeWorktreeFields = Effect.fn("runs.computeWorktreeFields")(function* (
  worktree: string,
  runDir: string,
): Effect.fn.Return<
  WorktreeFields,
  PlatformError.PlatformError | PermissionDenied | WorktreeInvalid,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const status = yield* readGitStatus(worktree);
  const baseline = new Set(
    sortedLines((yield* fs.readFileString(path.join(runDir, "baseline.txt"))).split("\n")),
  );
  const allowed = allowedPaths(yield* fs.readFileString(path.join(runDir, "contract.md")));
  const touched = yield* filesNewerThan(worktree, path.join(runDir, "start-mark"));
  return boundedFields(
    touched.sort(),
    status.filter((line) => !baseline.has(line)),
    allowed.length === 0
      ? null
      : status
          .map((line) => line.slice(3).replace(/^.* -> /, ""))
          .filter((file) => !allowed.some((entry) => covers(file, entry))),
  );
});
