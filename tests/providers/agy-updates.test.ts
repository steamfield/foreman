import { expect, it } from "vitest";
import { type AgySessionState, readNotification } from "../../src/providers/agy/events";
import { beginTurn, openedSession } from "../../src/providers/agy/turns";

const activeSession: AgySessionState = {
  turn: beginTurn(openedSession("write"), {
    turn: 1,
    kind: "start",
    input: "go",
    settings: { cwd: "/tmp", model: "m", effort: "low", tier: null, access: "write" },
  }),
  tools: new Map(),
  cwd: null,
};

const read = (update: unknown, state: AgySessionState | undefined = activeSession) =>
  readNotification({ method: "session/update", params: { sessionId: "a", update } }, state);

const events = (update: unknown) => read(update).inbound.events;

it("keeps a read completion when agy returns the file as text", () => {
  expect(
    events({
      sessionUpdate: "tool_call_update",
      toolCallId: "read",
      kind: "read",
      name: "read_file",
      status: "completed",
      rawOutput: "Showing lines 1-2 of 2\nalpha\nbeta",
    }),
  ).toEqual([
    { _tag: "ItemCompleted", turn: "t1", item: { kind: "tool", id: "read", name: "read_file" } },
  ]);
});

it.each([
  { rawOutput: `${"x".repeat(2048)}done`, outputTail: `${"x".repeat(2044)}done`, exitCode: null },
  { rawOutput: { output: "done", exit_code: 0 }, outputTail: "done", exitCode: 0 },
])(
  "keeps command output and available exit codes (case %#)",
  ({ rawOutput, outputTail, exitCode }) => {
    expect(
      events({
        sessionUpdate: "tool_call",
        toolCallId: "cmd",
        kind: "execute",
        args: { CommandLine: "echo done" },
        status: "completed",
        rawOutput,
      }),
    ).toEqual([
      {
        _tag: "ItemStarted",
        turn: "t1",
        id: "cmd",
        kind: "command",
        type: "execute",
        command: "echo done",
      },
      {
        _tag: "ItemCompleted",
        turn: "t1",
        item: {
          kind: "command",
          id: "cmd",
          status: "completed",
          command: "echo done",
          outputTail,
          exitCode,
        },
      },
    ]);
  },
);

it("accepts agy usage updates with turn metadata", () => {
  expect(
    events({
      sessionUpdate: "usage_update",
      used: 23,
      size: 1048576,
      _meta: { antigravity: { turnUsage: { inputTokens: 23 } } },
    }),
  ).toEqual([{ _tag: "Activity", turn: "t1" }]);
});

it.each(["tool_call", "tool_call_update", "agent_message_chunk"])(
  "identifies malformed %s without its payload",
  (sessionUpdate) => {
    expect(events({ sessionUpdate, toolCallId: "id", rawOutput: 42, content: "private" })).toEqual([
      {
        _tag: "DecodeIssue",
        turn: "t1",
        method: `session/update:${sessionUpdate}`,
        issue: "invalid",
      },
    ]);
  },
);

it("keeps a started command's text output when a later update completes it", () => {
  const started = read({
    sessionUpdate: "tool_call",
    toolCallId: "cmd",
    kind: "execute",
    args: { CommandLine: "echo done" },
    status: "in_progress",
  });
  const completed = read(
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "cmd",
      status: "completed",
      rawOutput: "done\n",
    },
    started.state,
  );

  expect(completed.inbound.events).toEqual([
    {
      _tag: "ItemCompleted",
      turn: "t1",
      item: {
        kind: "command",
        id: "cmd",
        command: "echo done",
        status: "completed",
        exitCode: null,
        outputTail: "done\n",
      },
    },
  ]);
});

it("reports an update with an invalid envelope without naming a kind", () => {
  expect(read({ sessionUpdate: 42, content: "private" }).inbound.events).toEqual([
    { _tag: "DecodeIssue", turn: "t1", method: "session/update", issue: "invalid" },
  ]);
});
