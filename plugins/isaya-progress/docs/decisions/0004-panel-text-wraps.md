# 0004: Panel text wraps; the panel asks for 56 columns

Status: accepted (supersedes the "text is clipped" part of 0002)

## Context

Decision 0002 draws each desktop card as one Svg at the pane's px width, with text estimated by an average character width and cut with an ellipsis (`fit`). The panel asked the host for 40 columns. In use, titles, the meta line (`3 · careful · opus · high`), notes and "steps not reported" were cut short. The person wants nothing cut.

The pane's width is ours to ask for: `$.ui.open({ columns })` opens the dock that wide, at most 45 % of the terminal's columns and at least 24. A width the person dragged wins.

## Decision

- **The panel asks for 56 columns** (`PANEL_COLUMNS`, about 440 px on the desktop). The host's cap and the person's drag still apply.
- **Text wraps; it is never cut.** The header title, card titles, the meta line, the steps line with its note, planned titles and meta, and the finished line break at word boundaries (`wrapLines`). A word too long for a line is split. Each card grows by one line step per extra line, and its Svg's `height` grows with it. The drawing reads that height back from the source (`svgHeight`).
- **Widths are estimated on the wide side** (`textPx`: per-glyph em shares for narrow, wide, capital and digit glyphs, plus 7 % for bold). Overestimating only wraps a little early. Underestimating would cut characters.
- **Meta and stats:** they share one line when both fit. Otherwise the stats move to their own line.
- **Header values** (COST / TOKENS / TIME) shrink to no less than 13 px rather than run into the next third.
- **Terminal:** titles, meta and note lines use `wrap: 'wrap'`.
- The 400-character safety cap on stored text (`clip`) stays. It is not a display cut.

## Alternatives considered

- **Shorter labels or a smaller font.** These only move the cut-off point. Rejected.
- **Sizing the request to the longest task title.** The content changes after the pane opens (notes, rounds), so wrapping is needed anyway. Rejected as extra complexity.

## Consequences

- Card heights vary. Tests check that every Svg's `height` prop equals its source height.
- If the real pane is narrower than the estimated px width, the right edge can still be clipped by the window. That is the "window very small" case.
- A proof script (kept outside this repo) rendered the longest realistic text at 56, 40 and 30 columns for a visual check.
