# Interface and motion references

Start with the audience, primary task, real content, and device constraints. Combine, adapt, or skip any reference. An original approach or a static presentation may be the best fit. For an incremental change, reuse existing tokens, components, and interactions. Extend the design system only where the requirements reveal a gap. Explain important trade-offs and record only the references used.

| Reference | When to use it |
| --- | --- |
| [Minimal Frontend](../../skills/minimal-frontend/SKILL.md) | Remove repeated copy, duplicate data, and unnecessary controls while preserving visual identity and interaction quality. |
| [Web Interface Guidelines](../../skills/web-design-guidelines/SKILL.md) | Check web interactions, forms, accessibility, and performance against AppFoundry’s guidance. |
| [Motion Design](../../skills/motion-design/SKILL.md) | Plan transitions, implement motion for web or Expo, diagnose problems, and verify the result. |
| [Interface Design](../../skills/interface-design/SKILL.md) | Organize information around the purpose of the screen and review the rendered task flow. |
| [Design System](../../skills/design-system/SKILL.md) | Define semantic tokens, component states, and handoffs between stages. |
| [React Best Practices](../../skills/react-best-practices/SKILL.md) | Review data fetching, state, rendering, and bundle size in React projects. |
| [Flow Verification](../../skills/flow-verification/SKILL.md) | Exercise selected journeys in browser or device tests and choose screenshots, assertions, and events as evidence. |
| [Visual reference prompts](visual-reference-prompts/prompts/) | Choose business or consumer prompts for product and landing pages. Compare the implementation with the prototype screenshots. |
| [Design library](style-library/catalog.json) | Review 50 product examples and 50 landing pages with zoomable screenshots and sources. The same curation controls cover 26 visual styles and 15 playable motion styles. |
| [Page layouts](layout-patterns.md) | Plan information hierarchy and breakpoints by page type. |
| [Motion selection](motion-selection.md) and [motion recipes](style-library/motion-patterns.json) | Choose where to apply motion, how to implement it, and how it behaves under reduced motion. |
| [Style selection](style-selection.md) | Choose a visual direction for the audience, task, device, and scope of change. |
| [Visual art direction](visual-art-direction.md) | Set the art brief, write image prompts in five layers, avoid generic imagery, and revise individual assets. |
| [Reference catalog](reference-library.json) | Find product and landing page examples by task, domain, and audience. Check when to avoid each approach. |
| [Landing Page Design](../../skills/landing-page-design/SKILL.md) | Plan conversion, structure the page, and verify the journey while preserving approved brand characteristics. |

## Visual references

Web studies reserve up to three images, starting with the user's references for the selected flow. Each library case identifies its image, task, layout, craft, limits and target. The judge sees the same references after the six candidates. First-impression reviews see one screenshot alone.

The gallery keeps the originals. For long `full` and `section` captures, the worker takes the top 16:10 viewport at native width. To show an interaction farther down, record its top pixel offset and the SHA-256 of the full WebP in [reference details](reference-details.json). Verify the crop after replacing a capture. A digest mismatch disables the detail. Each detail uses one image slot.

## How the pipeline uses skills

AppFoundry reads versioned Markdown from its own `skills/` directory. It passes selected sections to Codex according to the stage and platform. The guidance informs design, screen planning, contracts, prototyping, implementation, integration, and repairs. Web and mobile builds receive the relevant motion instructions for each platform.

Contracts, integration, repairs, and independent verification use stage-specific guidance on user flows and evidence. Independent review limits UI guidance to the platforms covered by the frozen UI cases. Generated projects carry reusable constraints into their design guidelines, lint checks, and end-to-end tests.

## External references

[Impeccable](https://github.com/pbakaus/impeccable) distinguishes four interface purposes (Operate, Read, Persuade, and Experience) and informs visual planning and review of rendered pages. See its [Apache-2.0 license](https://github.com/pbakaus/impeccable/blob/main/LICENSE) and [upstream notice](https://github.com/pbakaus/impeccable/blob/main/NOTICE.md).

See [third-party credits](../../THIRD_PARTY_NOTICES.md) for sources and license coverage.
