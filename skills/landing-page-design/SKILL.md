---
name: landing-page-design
description: Plan and verify a public landing page around one measurable visitor action and the project's approved design.
---

# Landing page design

## Strategy

Define the visitor, the question that brought them to the page, and the action they can take next. Decide where that action leads and what success looks like. Record the evidence available for each product claim and use a product demonstration when it explains the experience. Carry the project's chosen project-wide visual style and shared brand tokens into this route. Keep the public page's layout and entry distinct from the product workspace.

Set a descriptive HTML page title and a visible H1 that states the offer. Use H2 for the visitor's main questions and lower headings for nested content. Give H1, H2, body and the CTA distinct sizes, weights, line heights or spacing. Default to a shared heading family. A display face can be limited to the H1 when it fits the project and stays readable. Choose Simplified Chinese glyphs against the real headline and pair English by optical size, then check important labels and numbers in context.
Record optional type stacks in `typography.landing`: `body`, `heading`, and `hero`. Apply them only to the landing layout. Heading inherits body, and hero inherits heading. The body can use system fonts with language-appropriate fallbacks or an existing `typography.landingFamily`. Use the approved assets and design documents to carry the hierarchy through both prototype and implementation.

## Page structure

Choose sections based on the user's decision journey. The opening explains the outcome and gives the visitor an actionable next step. Add product explanation, examples, comparisons, or verified proof only if each section resolves a real hesitation. Keep the action, corresponding route, and important supporting information visible on narrow screens. The visitor should be able to use the page before animation or a slow asset finishes.

## Acceptance

Check the built route at representative phone, tablet, and desktop sizes. Verify that each primary CTA is consistent and has a valid destination, and that the action works from a signed-out visit. Exercise keyboard navigation, visible focus, reduced motion, form success and error states, and long content. Check the H1, H2, body and CTA with actual copy when a custom font is unavailable. Record browser evidence for agreed user flows and use existing lint and browser checks for rules that can be repeated.
