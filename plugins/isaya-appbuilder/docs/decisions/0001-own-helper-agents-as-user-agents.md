# 0001: Own helper agents as user agents

Status: superseded by 0002
Date: 2026-11-13

## Context
The skill spawns five tier agents. Their prompts tell helpers to report to iSaya Progress, and most of them default to Opus whatever the tier. The skill needs its own five agents (`isaya-light` ... `isaya-fable`). They can live as user agents in `~\.claude\agents\`, or the skill can become a plugin that bundles skill and agents.

## Decision
Five user agents in `~\.claude\agents\`. Their source lived in the developer's dev folder at `skill\agents\`, and they were installed by copying, like `SKILL.md` and `brief-template.md`.

## Reasons and alternatives
- Same install route as the skill already uses: copy files, show before/after, wait for a yes. Nothing new to learn or maintain.
- A plugin (skill + agents in one package, versioned) is the wanted end state: all files in one place instead of `skills\` and `agents\`. Not now: it needs a local marketplace, and plugin names are namespaced (the command and agent names change), so the naming is better decided once the new agents have run for a few days next to that plugin.

## Consequences
- The agents are visible to every session. Their descriptions say "spawned only by the /isaya-appbuilder orchestrator" so the main model does not pick them for other work.
- No version number: the dev folder copy was the source of truth.
- Temporary: a later step turns skill + agents into a plugin, with a superseding record. The dev folder already mirrored a plugin's layout (`skill\` → `skills\isaya-appbuilder\`, `skill\agents\` → `agents\`), so the files move unchanged.
