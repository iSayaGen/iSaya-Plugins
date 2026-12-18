# 0001: Own mod, separate from iSaya Ember

Status: accepted

## Context

iSaya Progress shows build progress. iSaya Ember shows usage, cache and keepwarm. Both are Claude Code mods in the iSaya look.

## Decision

- iSaya Progress is its own mod with its own code. It has no code dependency on iSaya Ember, in either direction.
- It is a separate mod from any third-party progress mod. Its code is our own; no code is copied from other mods.
- The panel only shows. It never starts agents, never changes files, and never acts on the build.
- No keepwarm and no usage band in this mod.

## Consequences

- Each mod can be installed, updated or removed on its own.
- Shared look comes from the iSaya design skill, not from shared code.
