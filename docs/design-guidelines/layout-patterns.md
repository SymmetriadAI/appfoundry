# Page structure and hierarchy

Give each region a distinct question or action. Merge redundant lists. Let a selected graph node reveal its blocker and next action. Keep accessible or searchable alternatives.

For frequent object switching, keep the desktop left sidebar mounted through detail, loading and failure. Persist collapse. Hover opens an overlay with pointer and keyboard access and Escape. On phones return focus to the drawer opener. Restore selection, filters and scroll on return.

Use these ratios as a starting point with actual content. Collapse columns where the minimum useful width no longer fits. Keep the H1 and primary entry in the first view at 1440 × 900 and 390 × 844.

| Archetype | Grid and priorities | Good | Bad |
| --- | --- | --- | --- |
| Dashboard | Lead with the metric or exception that governs the next decision, then show its trend and related work. | Link each measure to its evidence. | Equal emphasis for unrelated numbers. |
| Detail | Put the object, status and next action together, with related evidence below. | Preserve context when returning to the list. | Fragment one record across interchangeable cards. |
| List triage | One scanning column; desktop rows use roughly 5:2:2:2 for name, condition, owner and date. Narrow rows stack metadata under the name. | Priority queue and one create action before the list. Status uses text alongside its mark. | Four equal cards with competing actions and numbers before actionable rows. |
| Master–detail | 1:2 at desktop, with a 280px list minimum. Switch to separate list and detail views on narrow screens. | Keep selection and return scroll stable. Show the decision and next action in detail. | Shrink both panes until filenames, states and controls wrap on every row. |
| Focused form | Single 32–42rem column. Group related fields within 12px and separate groups by 24–32px. | Labels above inputs, conditions near their fields and one submit action. | Multi-column fields at 390px and required fields hidden behind settings. |
| Editorial landing | Art-directed hero (full-bleed showcase, dramatic typographic stage, or ~5:7 copy-to-visual split), with 64–120px between desktop sections and 40–72px on narrow screens. | Expressive headline, one primary CTA, bespoke visual artwork or interactive product demo, then proof and answers in narrative order. Alternate rich visual canvases with compact reading sections. | Equal flat feature tiles in every section, bare spec-sheet boxes without visual craft, or CTA pushed below the first screen. |
| Reading canvas | Keep continuous prose around 55–75ch in English, or 28–38 full-width CJK characters. Allow a margin rail only when it fits. | Short lead, clear H2 outline and block-specific spacing. | A full-width paragraph column and headings differentiated only by color. |
| Catalog grid | Use a track minimum around 240px and let the count respond to content. Reserve consistent media space. | Visible filters, stable item anatomy, a useful empty state and one page-level action. | Equal emphasis for every metadata field, icon-only filters and cropped item labels. |

Start with real Simplified Chinese and English copy, then inspect both at 390px. Use `:lang()` for reading measure and line height. Size text by role, allow headings and navigation labels to wrap at meaningful boundaries, and keep button labels whole by letting the button grow. Preserve long filenames and identifiers as selectable text with local wrapping or scrolling.

For deliberate single-line truncation, use CSS ellipsis and expose the complete value to users. Mark other intentional truncation with `data-intentional-truncate`. Mark a locally contained animated disclosure with `data-isolated-disclosure`.
