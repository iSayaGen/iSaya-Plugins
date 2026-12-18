# 0003: Live step reports from helpers

Status: accepted

## Context

Helpers report their own steps with the `step` tool, so their bar on the panel moves while they work. In a real build, two Sonnet/medium helpers called it once (`done: 0`) and never again, then showed FINISHED with 0/6 and 0/7. An Opus helper in the same build reported every step. The rule lived only in the agent file (the system prompt), and the tool was deferred, so a helper first had to remember to load it with ToolSearch. A comparable mod that never showed the problem lists its step tool up front, adds the rule to each worker's brief, and runs every worker on Opus or Fable.

## Decision

- **The `step` tool is listed up front** (`isDeferred: false`): it is always in the helper's tool list. `progress` stays deferred, since only the orchestrator calls it.
- **The rule goes into the brief.** At `agent.spawn`, a new top-level `isaya-*` helper gets a short step rule added to the end of its brief, unless the brief already names the tool. The rule ties reports to fixed moments: the plan first, step n before starting step n+1, and `done = total` before the final report.
- **A reminder for a helper that goes quiet.** A `tool.call` hook on every tool counts each helper's calls since its last `step` call. Every 8 quiet calls, if the helper is running and has no plan or has steps left, the tool result carries one line of context asking it to report. The count is kept in memory, not in `$.state`, so it never competes with the `step` tool's compare-and-set writes.
- **The step reply names the next moment** (`next: call step with done: 3 before you start step 4`).
- **The panel shows the gap.** A helper that finishes with steps left unreported shows them as hollow dim segments and "steps not reported".

## Alternatives considered

- **Only a clearer rule in the agent file.** The original failure was a system-prompt rule being dropped. Rejected as the only fix; the agent files were still reworded to match the brief.
- **Counting calls in `$.state`.** It survives a reload, but it writes on every tool call of every helper and fights the step writes (`BUSY`). Rejected.
- **Filling the bar to full when a helper finishes.** That would hide that steps were never reported. Rejected.

## Consequences

- The `step` tool's description is in every agent's tool list, the main session included: a few hundred tokens per session.
- Briefs of `isaya-*` helpers carry the step rule even when the orchestrator's template forgets it.
- A helper may get a reminder while it is in the middle of a long step. That is at most one line every 8 calls.
- Whether Sonnet and Haiku helpers now report every step is checked in a live build, not by unit tests.
