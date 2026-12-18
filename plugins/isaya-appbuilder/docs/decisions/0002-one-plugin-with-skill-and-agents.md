# 0002: One plugin with the skill and its agents

Status: accepted
Date: 2026-12-06

## Context
Decision 0001 installed the skill and its five tier agents by copying them into the user's Claude Code folders, and named a plugin as the wanted end state once the naming was settled. The naming is now settled: the plugin is called `isaya-appbuilder`, and the skill and agent names stay as they are.

## Decision
`isaya-appbuilder` is one Claude Code plugin that is its own marketplace: `skills/isaya-appbuilder/` (SKILL.md, brief-template.md) and `agents/` (the five `isaya-*` agents). It is installed with `claude plugin marketplace add <folder>` and `claude plugin install isaya-appbuilder@isaya-appbuilder`. Loose copies outside the plugin are removed. This supersedes 0001.

## Reasons and alternatives
- All files in one versioned package, installed and removed with one command, like the other iSaya tools.
- Names kept: plugin agents are shown as `<plugin>:<agent>` (`isaya-appbuilder:isaya-light`) and the skill as `/isaya-appbuilder:isaya-appbuilder`. iSaya Progress already recognises helpers in both forms. Shorter agent names (`light` ...) were rejected: they would match Progress's helper check only by chance.
- Kept as user agents (0001): rejected, two install routes and copies that can drift.

## Consequences
- SKILL.md names the agents with the plugin prefix when it spawns them.
- The agents load only in a new session after install or update.
- 0001's status is "superseded by 0002".

Note (2026-12-10, not part of the decision): the plugin no longer is its own marketplace. It lives in `plugins/isaya-appbuilder` of the `isaya-plugins` repo, which is the marketplace; the install id is `isaya-appbuilder@isaya-plugins` (iSaya-ecosystem decision 0010). The plugin, skill and agent names are unchanged.
