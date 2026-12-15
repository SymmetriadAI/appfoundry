# Visual Art Direction & Image Generation Guide

Use this guide across `design` (to lock direction in `DESIGN.md`) and `prototype` (to author `image_gen` prompts and review rendered assets).

## 1. Design Stage: Visual Art Direction Brief (`DESIGN.md`)

Include a concise **Visual Art Direction Brief** section in `DESIGN.md` covering:

- **Subject & 3-Second Recognition**: Define the real product artifact, physical object, environment, or human workflow that visitors must recognize within 3 seconds.
- **Medium Decision (`meta.visualMedium` in `design-tokens.json`)**:
  - Set `meta.visualMedium: "product-ui-stage"` by default for developer tools, workbenches, analytics, and B2B SaaS. The prototype stage then restricts `image_gen` to `brand/logo.png` and builds crisp layered HTML/CSS/SVG **Product UI Stages** (real controls, diffs, logs, charts, multi-device frames) rather than abstract AI illustrations.
  - Set `meta.visualMedium: "bespoke-imagery"` or `"hybrid"` when consumer products, physical goods, hospitality/food, editorial stories, characters, or spatial scenes gain authenticity from bespoke generated photography or illustration alongside `brand/logo.png`.
- **Token Palette Anchor**: Bind imagery to exact HEX values from `design-tokens.json` (`background`, `surface`, `accent`, `text`) plus lighting mood (e.g., diffused north daylight, warm tungsten studio, dark architectural rim light).
- **Series Continuity**: Lock one unified rendering medium, lighting direction, lens/perspective, and surface finish across every generated visual so all images feel shot or illustrated in the same campaign.
- **Framing & Copy-Safe Space**: Assign container aspect ratios (`16:9` hero, `4:3` feature, `1:1` mark/card, `3:4` mobile/editorial) and specify quiet negative-space zones where headlines or CTAs sit.

## 2. Prototype Stage: `image_gen` Prompt Craft

Request PNG for every declared visual asset. Compose each `image_gen` prompt from five explicit layers: **Subject -> Medium & Material -> Composition & Aspect Ratio -> Lighting & Token HEX Palette -> Exclusions**.

- **Brand Logo (`brand/logo.png`)**: Always pass `transparent_background=true` and request PNG. Describe a standalone geometric or symbolic emblem legible from `24px` to `128px`, balanced negative space, crisp silhouette, anchored to the brand `accent` and `text` HEX. Exclude backgrounds, frames, mockups, watermarks, and incidental letters.
- **Cutout Objects (`transparent_background=true`)**: Use only for isolated physical products, icons, or editorial spot artwork floating over CSS surfaces. Require clean alpha edges with zero baked drop-shadow halos or rectangular borders.
- **Full-Bleed Scenes & Photography (opaque)**: Match outer background tone to the surrounding `--color-background` or `--color-surface` HEX (or frame intentionally full-bleed inside rounded/cropped containers). Specify camera distance, focal depth, texture realism, and quiet negative space for overlays.
- **Multi-Image Consistency**: Repeat the shared medium, color grade, lighting angle, and material cues verbatim across every call in the set; never mix flat vector cartoons with hyper-real photography on the same page.

## 3. Anti-AI-Slop Prohibitions

- Never ask `image_gen` to draw UI text, code snippets, terminal output, tables, or buttons—render all typography and controls in real HTML/CSS/SVG.
- Never generate generic tropes detached from the product: floating glowing crystals, obsidian monoliths, neon glass brains, blue circuit-board heads, stock handshakes, or people pointing at holograms.
- Never allow watermarks, accidental picture frames, cropped limbs, muddy contrast, or harsh white sticker seams on dark themes.

## 4. Visual Self-Review: Selective Regeneration

When reviewing rendered screenshots in prototype refinement:
- Keep visuals that pass 3-second recognition, match token colors, and integrate seamlessly.
- If a specific PNG shows garbled text, off-palette clash, wrong framing, harsh seams, or off-theme clutter, either remove it in favor of a sharper Product UI Stage or **selectively regenerate only that asset** via `regeneratedVisuals` (reusing its `id`), leaving the logo and working visuals intact.
