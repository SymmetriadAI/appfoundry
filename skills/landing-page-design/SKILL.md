---
name: landing-page-design
description: Plan and verify a high-craft public landing page around one measurable visitor action and the project's approved design.
---

# Landing page design

For content planning, use [the editorial guide](references/content.md) before choosing a composition. Respect an existing LANDING-CONTENT.md as source material. Review the rendered copy against each visitor question after layout, including its evidence and limits. The project scope takes precedence.

## Strategy

Define the visitor, their question, and the next action with its destination and success state. Ground every claim in real evidence. Keep shared brand cues and adapt typography, density, imagery and movement to the public audience. Keep the public route distinct from the product workspace.

Every hero centerpiece and section visual must pass a 3-second product recognition test: a visitor glancing before reading captions should recognize the product domain. Never use generic abstract 3D sculptures, floating metallic/obsidian slabs, crystals, or off-theme hardware metaphors. Choose the medium that serves the actual content. Product UI Stages, accessible live demonstrations, original photography, illustration, or typography alone can all work. Keep UI text and controls crisp and functional.

Set a descriptive `<title>` and a visible H1 stating the offer with conviction, with H2 for main visitor questions and clear scale, weight, line-height, and spacing contrast across H1, H2, body, and CTA. Default to a shared heading family; reserve a display H1 only when it stays legible. Check Simplified Chinese glyphs on the real headline and pair English by optical size. Record optional `typography.landing` (`body`, `heading`, `hero`) scoped to the landing layout (`heading` inherits `body`; `hero` inherits `heading`); the body can use system fonts with language-appropriate fallbacks or an existing `typography.landingFamily`. Specify a landing-only display size for the actual desktop H1 (try 56–72px for a flagship hero), its narrow size and the intended line breaks in both languages. Select a locally available heading face with the right glyphs or give the system stack character through weight, spacing and line length. Decide separately whether a logo or any generated artwork would improve the page. Respect the existing identity and user preferences.

For a developer tool, name a specific artifact from the supplied material in DESIGN.md, such as a terminal command or a diff. Plan a contrasting work surface for that artifact inside the hero. For multi-step workflows, specify which step gets the detailed demonstration and how visitors reach the others.

## Page structure

Choose sections based on the user's decision journey. The opening makes an immediate visual and conceptual impression, explains the outcome, and gives the visitor an actionable next step. Add high-craft Product UI Stages, live interactive demonstrations, domain-authentic generated scenes, comparisons, or verified proof wherever each section resolves a real hesitation and deepens brand presence—avoiding off-theme abstract props. Keep the action, corresponding route, and important supporting information visible on narrow screens. The visitor should be able to use the page before animation or a slow asset finishes.

Choose a hero composition that fits the visual story—a full-bleed showcase canvas, a dramatic editorial poster layout, an interactive product sandbox, or an asymmetric 5:7 split—then stack copy and primary action before optional artwork on narrow screens. For a developer-tool stage, show one inspectable work artifact inside the window: a compact diff, a terminal transcript or a build result grounded in the accepted workflow. Use a contrasting panel tone and one focused highlight chosen from the approved palette. For a sequence, feature one step in detail and compose the others as a compact rail or timeline; keep all steps readable without scripts. Alternate dramatic visual canvases, interactive product demos, and compact reading columns with generous separation so the page has genuine rhythm instead of flat repetitive bands. With literal Chinese and English copy, check that the full headline and primary action fit the first viewport. Use motion only where it clarifies the action or the relationship between sections. Static treatments are valid. Keep copy and links available immediately and preserve native scrolling.

## Acceptance

Check the built route at representative phone, tablet, and desktop sizes. Verify that each primary CTA is consistent and has a valid destination, and that the action works from a signed-out visit. Exercise keyboard navigation, visible focus, reduced motion, interactive demonstrations, form success and error states, and long content. Check visual craft, 3-second subject relevance of every visual centerpiece, rendered imagery, and the H1, H2, body and CTA with actual copy when a custom font is unavailable. Record browser evidence for agreed user flows and use existing lint and browser checks for rules that can be repeated.
