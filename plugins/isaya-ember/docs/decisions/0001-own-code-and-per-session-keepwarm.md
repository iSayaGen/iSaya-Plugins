# 0001: Own code and per-session keepwarm

Status: accepted; (c) superseded by 0002
Date: 2026-11-11

## Context
The mod is built alongside existing Claude Code mods. Its keepwarm feature pings the API to keep the prompt cache warm, which costs tokens. Users may be away from a session and want to come back to a warm one.

## Decision
(a) All code is our own. Reference mods are read to understand mechanisms only, never copied. Anything derived from another project keeps that project's original MIT notice in `THIRD-PARTY.md`.

(b) Keepwarm is off by default in every new session. Each session has its own switch. No command changes all sessions. A global default only affects new sessions.

(c) Keepwarm exists so the user can be away and return to a warm session. It pings about every 50 minutes after the last request, including the last ping before the 5H reset, and stops at the 5H reset.

## Consequences
- Code review must check for copied reference code.
- No global keepwarm switch exists; every session is controlled separately.
- Users pay for pings only in sessions where they turned keepwarm on.
