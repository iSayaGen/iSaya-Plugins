# 0002: Panel drawn as sized Svg cards

Status: accepted (text clipping superseded by 0004: text now wraps)

## Context

The agents panel shows a header, helper cards, planned tasks and a finished line. Its look (rounded corners, per-side accents, the ember sprite and the weighted strip) needs shapes the engine's Box cannot draw. On the desktop, the engine stretches an Svg to the slot it is given, so an Svg drawn for one size is distorted at any other size.

## Decision

- On the desktop, the panel draws each card as one Svg. Its width equals the pane's px width (`panelWidth(bodyColumns)` = `max(240, min(900, bodyColumns × 8 − 8))`), and it sets explicit `width` and `height`.
- Text inside a card is part of the Svg, so it is safe only at that exact size. Text widths are estimated (fit by an average character width, `fit`).
- The 6 px gap between cards is drawn into each Svg. The panel does not use `gap`.
- The terminal gets Text lines only (no Svg, no boxes).

## Alternatives considered

- **Box with borders and Text.** Boxes have no per-side borders and square corners only, so the card's accents and rounded corners could not be drawn. Rejected.
- **Small Svg shapes only (for example a ring or a strip), with Text outside them.** A shape is stretched to its slot, so it still changes shape at other widths. Rejected.

## Consequences

- Each card is pixel-exact at the pane's width. When the person resizes the pane, the panel redraws at the new width.
- Text is positioned by estimate, so a very long title is clipped (`fit`) rather than wrapped.
- Any change to the card layout is a change to the Svg builders in `hooks/panel.ts`, and is checked against the rendered panel.
