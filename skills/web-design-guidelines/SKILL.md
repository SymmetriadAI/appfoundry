---
name: web-design-guidelines
description: Design and verify keyboard-friendly, responsive web interactions using the project's own checks.
---

# Web interface guidance

- Match controls to user intent. Use a link that lands at a destination for navigation and a button for an action. Each control needs a name a person can recognize by sight, keyboard, or assistive technology.
- Walk the flow using the keyboard. Keep focus visible and place it according to the change that just happened. Return the user to the initiating control when an overlay dismisses.
- Lay out forms around the information needed to finish the task. Keep invalid field text near the field, leave valid inputs intact, and give a clear next action. Show loading, empty, successful, and interrupted states when they affect the user.
- Test the real page with representative long text and a narrow viewport. Confirm that controls remain reachable and distinguishable without hover, and that browser Back and deep links match the page state.
- Keep assets and interactive work proportional to the flow. Use project lint for reliable semantic checks and browser assertions when outcomes depend on timing, focus, viewport, or interaction.

## External reference

[Vercel Web Interface Guidelines, pinned revision](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md)
