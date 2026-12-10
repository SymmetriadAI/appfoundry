---
name: design-system
description: Define and implement reusable design tokens and component states in the project's existing design system.
---

# Design system

## Specify

For each reusable choice, give the design token a role, value and target. Distinguish foundation values from their semantic uses. Record text, background, focus and action roles, spacing, type and size breakpoints, and the states that use each role. Specify the existing component or library primitive for each shared interaction. Describe required states and behavior on the selected platforms in the design documents.

## Implement and check

Keep the token source and its consumers in sync. Reuse component states for default, focus, loading, error and disabled behavior where applicable. Verify representative states with actual content and the project's existing checks. If the project already enforces a token or component boundary mechanically, extend the existing rule for the affected scope and include its config in the check manifest. Keep changes compatible with previous callers and platforms on incremental work.

[External reference · ClaudeKit Design System](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/main/.claude/skills/design-system/SKILL.md)
