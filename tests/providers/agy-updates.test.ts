import { expect, it } from "vitest";
import { readNotification } from "../../src/providers/agy/events";
import { openedSession } from "../../src/providers/agy/turns";

function events(update: unknown) {
  return readNotification(
    { method: "session/update", params: { sessionId: "a", update } },
    {
      turn: { ...openedSession("write"), turn: "t1", outstanding: 1 },
      tools: new Map(),
      cwd: null,
    },
  ).inbound.events;
}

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
  { rawOutput: "x".repeat(2048) + "done", outputTail: "x".repeat(2044) + "done", exitCode: null },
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
