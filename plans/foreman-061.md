# Plan: Reliable run reports for 0.6.1

Skill: deliver. Profile: deliver.
plan_graph: /Users/riley/.codex/plugins/cache/claude-essentials/ce/6.4.0/shared/scripts/plan_graph.py
Started: 2026-12-28. Timebox: none. Landing branch: deliver/foreman-061.
Gate: `bun run check` (170s). Filtered tests: `bun run test:unit tests/run-worktree.test.ts`. Typecheck: `bun run typecheck`.
Runner: plain commands.
Worktree setup: `bun install --frozen-lockfile`.

## Spec

Keep status and wait usable with ignored artifacts and large Git listings (#3). Preserve agy tool completions and identify malformed notifications (#14). Release through the existing tag workflow after verification.

Assumptions: preserve baseline comparison, scope rules and existing 50-row text previews. Keep complete reads for baseline creation, read-only enforcement and cleanup. No new options, storage changes or provider version policy changes.
Error model: only oversized review lists degrade to a counted preview. Real Git and filesystem failures still propagate. Malformed known updates give a decode warning naming just the kind.

## Contracts

Digest gains optional worktreeTotals with filesWritten, newInGitStatus and nullable outsideMayChange counts when a list is truncated. The release owner wires totals into monitor and overview and handles the changelog, architecture and version. ACP schemas describe rawOutput, the adapter translates to existing events and the supervisor logs DecodeIssue.method.

## Phases

### Phase 1: Report writes and agy completions accurately

Scaffold: 1a992ae
Tag: foreman-061-phase-1
Demo: run status and wait with 10,000 ignored then visible trace paths and replay the recorded agy messages.
Test cases: Git excludes ignored files, honors negation and keeps tracked writes matching ignore patterns. Oversized porcelain output keeps complete rows, counts omissions and leaves strict callers strict. Existing tests cover symlinks, vanished paths and real Git errors. ACP string read completion, string command output, structured output, usage, malformed tool and message diagnostics.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | src/core/runs/worktree.ts, src/core/runs/digest.ts, src/core/process.ts, tests/worktree-regressions.test.ts | src/supervisor/registry.ts | tests/run-worktree.test.ts, tests/process.test.ts | opus | merged | t3/worktree-digest-truncation | Accurate bounded digest |
| b | S | src/schemas/acp.ts, src/providers/agy/events.ts, tests/providers/agy-regressions.test.ts | src/providers/output-tail.ts | tests/providers/agy-updates.test.ts | opus | merged | t3/agy-tool-output-tail | All captured shapes decode |

#### Lane a brief

- Preserve computeWorktreeFields and buildDigest signatures. Report only eligible regular files newer than start-mark. Use Git ls-files --cached --others --exclude-standard -z or equivalent, handling nested rules, spaces, negations and tracked files. Preserve existing prune names, no symlink traversal and vanished path handling. Keep slash-separated raw names for writes. Stay within the parent Git index for submodules.
- Stream complete Git listings without changing global command caps, allow strict readGitStatus callers to receive every row even over 1 MiB. Keep errors for invalid repos and nonzero exits. Bound each digest list at 1 MiB of whole lines. Compare baseline and scope before truncation. Sort as before. Include worktreeTotals (same keys as lists) via WorktreeFields and Digest on truncation only. Include omitted counts in warnings and compute text preview remaining counts from totals.
- Mutations: include ignored files, fail on overflow, or silently omit entries. Run bun run test:unit tests/run-worktree.test.ts tests/process.test.ts tests/worktree-regressions.test.ts and bun run typecheck.
- Review: lane for the additive JSON field.

#### Lane b brief

- Accept string or structured rawOutput in Acp.ToolCall. Preserve command outputTail for either form, null exit code for a string. Handle tool_call and tool_call_update. Keep usage_update as activity. For invalid known kinds pass session/update:<kind> via DecodeIssue.method to the existing warning and logger. No payloads or dynamic unvalidated names in diagnostics. Keep generic bad-envelope behavior.
- Structured output means the existing RawOutput schema. Other shapes stay invalid. Mutations: reject string, discard string command tail, omit kind. Run bun run test:unit tests/providers/agy-updates.test.ts tests/providers/agy-connection.test.ts tests/acp-schemas.test.ts tests/providers/agy-regressions.test.ts and bun run typecheck.

## Log

Reproduced both reports with the published binaries. The ignored-file crash in 0.3.1 became a noisy listing in 0.6.0. Large visible listings still fail.
Plan review added full reads for enforcement, exact totals, scoped Git enumeration and explicit test filters. The 1.5.32 read_file shape lives directly in the regression test. Broader unobserved rawOutput shapes stay invalid so malformed messages remain visible. Release follows the repo's main-only procedure after the implementation phase.

Review and QA confirmed both 10,000-file cases. Preserved a leading U+FEFF in Git paths. The lane review identified the same output limit on read-only snapshots. Verified failure at 26,000 files and switched hash-object to the complete listing reader. Verified that all 26,000 hashes arrived.

All five agy logs replayed without decode failures. A live 1.5.32 write completed and the malformed-message probe logged only the known kind. The two agy test files were combined after landing.

Final review moved the overflow test to the read-only hash function. Reverting that function reproduced the test failure. The review also caught a lost scope marker after truncation, a leading U+FEFF stripped from quoted Git paths and unbounded read-only violation warnings. Added regression coverage for each and documented the error paths.

## Follow-ups
