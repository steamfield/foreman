// Session updates that span several messages or arrive with a broken envelope;
// agy-updates.test.ts covers single updates.
import { expect, it } from "vitest";
import { type AgySessionState, readNotification } from "../../src/providers/agy/events";
import { openedSession } from "../../src/providers/agy/turns";

const activeSession: AgySessionState = {
  turn: { ...openedSession("write"), turn: "t1", outstanding: 1 },
  tools: new Map(),
  cwd: null,
};

const read = (update: unknown, state: AgySessionState | undefined = activeSession) =>
  readNotification({ method: "session/update", params: { sessionId: "a", update } }, state);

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
