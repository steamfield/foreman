import { Effect, type PlatformError, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process";
import { PermissionDenied, WorktreeInvalid } from "../errors";

export const commandOutputLimit = 1_048_576;
export const diagnosticTail = (text: string) =>
  text.trimEnd().split("\n").slice(-20).join("\n").slice(-4096);

interface CaptureOptions {
  readonly output?: "complete" | "tail";
  readonly maxOutputBytes?: number;
}

const captureTail = Effect.fnUntraced(function* <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  limit: number,
) {
  let tail = new Uint8Array(0);
  let truncated = false;
  yield* Stream.runForEach(stream, (chunk) =>
    Effect.sync(() => {
      const length = Math.min(limit, tail.length + chunk.length);
      truncated ||= tail.length + chunk.length > limit;
      const next = new Uint8Array(length);
      const kept = Math.min(chunk.length, length);
      next.set(tail.subarray(tail.length - (length - kept)));
      next.set(chunk.subarray(chunk.length - kept), length - kept);
      tail = next;
    }),
  );
  return { text: new TextDecoder().decode(tail), truncated };
});

/** Collects every separator-terminated record, plus a final unterminated one, without a size cap. */
const collectRecords = Effect.fnUntraced(function* <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  separator: "\n" | "\0",
) {
  // Git emits raw path bytes. A leading U+FEFF belongs to the first file name.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const records: string[] = [];
  let partial = "";
  const append = (text: string) => {
    const parts = (partial + text).split(separator);
    partial = parts.pop() ?? "";
    for (const part of parts) records.push(part);
  };
  yield* Stream.runForEach(stream, (chunk) =>
    Effect.sync(() => append(decoder.decode(chunk, { stream: true }))),
  );
  append(decoder.decode());
  if (partial !== "") records.push(partial);
  return records;
});

/** Drain both pipes while waiting; the scope owns cancellation and process cleanup. */
const runCommand = Effect.fnUntraced(function* <A>(
  command: ChildProcess.StandardCommand,
  readStdout: (
    stdout: ChildProcessSpawner.ChildProcessHandle["stdout"],
  ) => Effect.Effect<A, PlatformError.PlatformError>,
  stderrLimit: number,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command.command, command.args, {
          ...command.options,
          stdout: "pipe",
          stderr: "pipe",
          forceKillAfter: command.options.forceKillAfter ?? "2 seconds",
        }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [readStdout(handle.stdout), captureTail(handle.stderr, stderrLimit), handle.exitCode],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, code };
    }),
  ).pipe(
    Effect.mapError((error) => {
      const subject = `${CommandLine.display([command.command, ...command.args])}${command.options.cwd ? ` in ${command.options.cwd}` : ""}`;
      const reason = `${error.reason.method} (${error.reason._tag})${"pathOrDescriptor" in error.reason ? `: ${error.reason.pathOrDescriptor}` : ""}`;
      return error.reason._tag === "PermissionDenied"
        ? new PermissionDenied({
            detail: `Cannot run ${subject}: ${reason}. Check the executable and directory permissions, then retry.`,
          })
        : new WorktreeInvalid({
            detail: `Could not run ${subject}: ${reason}. Install ${command.command} or correct the executable and working directory, then retry.`,
          });
    }),
  );
});

/**
 * Runs a command with bounded output, failing on overflow unless a tail is enough.
 * @throws {PermissionDenied} When the caller cannot run the command.
 * @throws {WorktreeInvalid} When spawning, reading or capturing the requested output fails.
 */
export const commandResult = Effect.fnUntraced(function* (
  command: ChildProcess.StandardCommand,
  options: CaptureOptions = {},
) {
  const limit = options.maxOutputBytes ?? commandOutputLimit;
  if (!Number.isSafeInteger(limit) || limit <= 0)
    return yield* new WorktreeInvalid({
      detail: "Command output limit must be a positive integer.",
    });
  const { stdout, stderr, code } = yield* runCommand(
    command,
    (stream) => captureTail(stream, limit),
    limit,
  );
  const overflowNote =
    stdout.truncated || stderr.truncated
      ? `Command output exceeded ${limit} bytes per stream; only the tail was retained.`
      : undefined;
  if (overflowNote && options.output !== "tail")
    return yield* new WorktreeInvalid({
      detail: `${CommandLine.display([command.command, ...command.args])} exited ${code}${command.options.cwd ? ` in ${command.options.cwd}` : ""}: ${overflowNote}\n${diagnosticTail(stdout.text)}\n${diagnosticTail(stderr.text)}\nInspect the command and reduce its output before retrying.`,
    });
  return {
    stdout: stdout.text,
    stderr: stderr.text,
    code,
    ...(overflowNote
      ? {
          truncated: { stdout: stdout.truncated, stderr: stderr.truncated },
          overflowNote,
        }
      : {}),
  };
});

/**
 * Runs a listing command and returns every stdout record, however large the listing is. Stderr
 * keeps only its tail. Callers check `code`: a nonzero exit is not a failure here.
 * @throws {PermissionDenied} When the caller cannot run the command.
 * @throws {WorktreeInvalid} When spawning or reading the command fails.
 */
export const commandRecords = Effect.fnUntraced(function* (
  command: ChildProcess.StandardCommand,
  separator: "\n" | "\0",
) {
  const { stdout, stderr, code } = yield* runCommand(
    command,
    (stream) => collectRecords(stream, separator),
    commandOutputLimit,
  );
  return { records: stdout, stderr: stderr.text, code };
});
