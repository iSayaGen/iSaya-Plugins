# 0005: Keepwarm is turned on only by the person

Status: accepted
Date: 2026-12-09

## Context
The `/isaya-ember warm…` command already refuses anything the person did not type at the prompt. The `keepwarm` agent tool, though, accepted `on` and `8h` from the main session's model. A prompt injection in a file or a web page could then make the model start hours of pings that spend 5H usage while the person is away, and the reserve guard (0003) would then block the person's own work.

## Decision
The `keepwarm` tool only switches keepwarm off. Its schema takes `state: "off"` only. A call with `on`, `8h` or `12h` changes nothing and answers `refused: "person-only"` with a message that tells the model to ask the person. Turning keepwarm on stays with the person: `/isaya-ember warm`, `warm 8h` or `warm 12h` typed at the prompt, or the band's Turn on and 8h buttons. This changes the tool contract of 0001 and 0002; their modes and stop rules stay as they are.

## Reasons and alternatives
- Turning on is the costly direction; turning off only saves usage, so the model may still do that.
- Alternative: the tool asks the person first (a confirmation). Not chosen: the command and the button already are that confirmation, with no new UI.

## Consequences
- An agent that wants keepwarm (for example isaya-appbuilder at the start of a long build) asks the person to type `/isaya-ember warm` or press Turn on.
- The usage tool still reports keepwarm and the reserve, so an agent can see whether the person turned it on.
