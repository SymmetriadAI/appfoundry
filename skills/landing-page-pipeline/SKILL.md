---
name: landing-page-pipeline
description: Design a public product landing page from repository evidence and two or three complementary visual references. Use for new landing pages or substantial redesigns, from positioning through rendered-page critique.
---

# Landing page production

## Product discovery

Read the confirmed scope, README, routes, working UI, available screenshots, brand assets and existing copy. Write PRODUCT_BRIEF.md. Identify the visitor, job, alternative, mechanism, concrete outcome, strongest proof and one primary conversion. Cite repository paths for shipped claims. Label planned capabilities and unknowns. Carry the requested language, audience and section-order constraints forward. A greenfield brief can establish intent, but cannot establish a shipped feature, endorsement or metric.

## Reference distillation

From an AppFoundry checkout use `npm run references -- <keywords>` or open its workbench design library. Search the landing reference catalog by product, visitor decision, proof, and composition. Use the workbench’s story filter or `npm run references -- search "product demonstration" --story` for section-level evidence. Select two or three distinct sites. Give each a different design question, such as making a workflow legible or timing the first request to sign up. Prefer evidence with a complete scroll and mobile view. Prioritize a relevant user-named example. Resource directories help find examples; a listing is not a studied page.

Query the maintained local reference index for the audience, product task and design question. Compare the shortlisted design cards, credited observations, capture dates and actual viewport coverage. Open the selected archived images and verify their relevance to the current brief. Inspect rendered desktop and mobile evidence. For an archived capture, record the date, viewport coverage and original site. Follow the eye through the opening and scan the entire scroll. Compare hero focal point, typographic contrast, grid, palette, product imagery, section transitions, interactions, motion and CTA timing. Distinguish direct observation, inference and unavailable evidence. A still cannot prove motion, conversion, keyboard behavior or performance. In REFERENCE_STUDY.md compare the cases side by side. For each insight connect an observed detail to its likely function, a specific adaptation to this product and one tradeoff or pattern to avoid. Record the visible post-hero sequence, the question each section answers, the product evidence, and the transition to the next section. Follow and distinguish verified cross-page destinations, same-page actions, and unknowns. A partial capture can inform one section and must be identified as partial. For a whole-page case, trace at least three post-hero sections. Synthesize principles across cases. Use original copy, artwork, product UI and composition.

## Creative direction

Describe two or three genuinely different directions in DESIGN_DIRECTION.md. Vary the organizing idea, typography, product demonstration, composition and motion. Select one against the visitor's job, available proof and primary action. Name what each reference contributed and what was rejected. Honor an explicit approval checkpoint when present.

## Product storytelling

Write PAGE_STRUCTURE.md with each section's visitor question, takeaway, visual proof, transition and next action. Write actual localized headline, explanation, CTA and destination in COPY.md. Within the first viewport show what is offered, who benefits, and the next step. Use the real product doing a recognizable task. Map the opening, proof, walkthrough and next action to the product’s own flow where relevant. Include the product input, state and output in a real example. Change composition when the visitor’s task changes. For each section, connect what the visitor now knows to the next section or real destination and note the relevant reference evidence. Keep only sections with a distinct job.

## Visual design and implementation

Write DESIGN.md covering the whole page, responsive art direction, typography, surfaces, spacing, image crops, components, focus, breakpoints and reduced motion. Compose an original hero and vary density as the evidence changes. Use the established project identity and working stack. Render visual prototypes, then implement the approved narrative and real CTA destinations on the shipping routes. Use the prototype as the visual target and the working product as the source of claims.

Record which original brand asset appears in the masthead and where the browser icon comes from. Reuse approved brand artwork or the mark delivered by the prototype stage. Pair a standalone transparent mark with the visible product name in HTML. If an approved full wordmark already includes the name, give it an accessible name and render it once. A UI screenshot or launcher tile is unsuitable as a masthead asset. Use a purpose-sized favicon from the same identity when needed.

## Visual QA

Capture the running implementation at widths 1440, 1024 and 390. Exercise CTA destinations, forms where present, keyboard focus and reduced motion. Inspect overflow, image loading, layout, console errors and mobile reading order. Check the masthead mark on the actual background at all three widths for aspect ratio, clipping, alignment and a single accessible product name. Check the favicon link separately if present. Have an independent viewer look only at the rendered page and record the product, audience, benefit, next action and remaining confusion. Compare that reading to the brief and the chosen direction. Record evidence, blockers, corrections and the latest verification outcome in QA_REPORT.md. Fix critical issues and recapture. Deliver the runnable page, design documents and current screenshots.
