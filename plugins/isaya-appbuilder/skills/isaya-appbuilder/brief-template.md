# Helper brief template

The helper cannot see the chat. Everything it needs is in the brief; it reads other files only when the brief does not answer something. Keep it tight: paste this task, not the whole plan.

The `isaya-*` agent already carries the standing rules (scope, no design decisions, verify, no commit, stop rule, progress steps, report format). The brief only adds what is specific to this task. With a `general-purpose` fallback, paste the agent file's body (everything below its frontmatter) at the top of the brief.

The title line's `<title>` is the task title from the plan, and the same text goes into the Agent tool's `description`.

```
Task <n>: <title>   (agent isaya-<tier>, model <model>, effort <effort>)

## Goal
<one paragraph from the plan: what, where, definition of done>

## Read only this
- <file> lines <a>-<b>, or section "<heading>": <why>
- Contracts used (from filemap.md's contracts block):
  - <module>: <exports / events>   (3 to 5 at most; shared code is imported, never copied)
- Design (pasted from the plan's design notes):
  <the exact lines this task needs>
- Mockup: <file>, panel <selector or line range>; or the panel's HTML pasted here.

## Every brief carries
<paste the plan's "Every brief carries" section: repo safety, git rules, project rules>

## Test setup
<one line: how tests run, env vars, fixtures>
Summary-only form: <e.g. `pytest -q`; the command whose output is just failures and the result line>
Fixture server: <port> with switches <e.g. slow list, Terminal off>. Never touch the user's real server <port>.

## Edge cases to cover
<list, especially states: empty, slow, missing, changed on disk, after a break>

## Verify
- Automated: <tests to add or run>
- Live: run your own checks on the fixture server. Return **one proof screenshot per check**, at true size for visual work. Close the tabs you opened and stop the servers you started.

## Rules for this task
- Update filemap.md (and its contracts block) when you add or move files or exports.
- Safety areas in this task: <e.g. path gate, query limits, saved files; or "none">. (Medium and Light helpers call the advisor before reporting if they changed one.)
- <anything else only this task needs; the standing rules are in your agent>
```
