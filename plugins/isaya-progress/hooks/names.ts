// names: the full tool names the model calls (mcp__<plugin>__<name>), and the one
// XML escape for SVG text and attributes. A leaf module (imports nothing), so any
// hook module can use them without an import cycle.

export const PROGRESS_TOOL = 'mcp__isaya-progress__progress'
export const STEP_TOOL = 'mcp__isaya-progress__step'

/** Escapes text for SVG markup, in text and in attribute values alike: & < > ". */
export const xml = (s: unknown): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
