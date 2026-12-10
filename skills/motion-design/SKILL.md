---
name: motion-design
description: Design, implement, and verify purposeful interface motion for Web and Expo or React Native.
---

# Interface motion

## Design

Start with the change a user needs to notice or understand. Identify its trigger, how the end state is communicated, and what happens on a second input before the first transition ends. Frequent operations should stay immediate. Add tokens only where the project uses the pattern repeatedly. Describe a reduced-motion treatment that gives the same information and offers the same action.

## Find useful motion

Walk the main flow and identify points where the user could lose track of an object, an action's outcome, or the relationship between screens. Prioritize the moments with both an observable state change and a task benefit. Keep the static version as a first choice for repetitive actions.

## Choreography

For coordinated entrances and exits, show the content required for the next action first. Order supporting changes by their relationship to that action. Keep important controls available throughout and handle a new input from the current visual state. Use a small number of reusable patterns across similar screens.

## Diagnose motion

Compare the failing transition with its intended starting, interrupted, and ending states. Check rapid repeat input, device preferences, focus, and hit testing before adjusting timing. If the measured issue is rendering cost, isolate the expensive property or state update and recheck the same action with the existing runner.

## Web

Use an inexpensive CSS transition for local feedback when the existing component is sufficient. Choose properties in light of the actual layout and avoid forcing layout work on each frame of small decorative changes. Match enter and exit behavior to focus, pointer hit testing, and async transitions. Honor `prefers-reduced-motion` for nonessential movement.

## Expo and React Native

Use native navigation and the project's established feedback primitives. A press or drag must work without hover and leave alternate controls available. Keep per-frame touch updates outside the React render path where the existing stack supports it. Honor the device's reduce-motion setting and pair any haptic with visible state.

## Verification

Replay rapid input and the normal sequence. Check that the final state and focus are correct, that the transition can stop cleanly, and that the reduced-motion variant preserves the whole task. Verify on the target platform with the project's existing tools.

## External references

- [Emil design engineering](https://github.com/emilkowalski/skills/tree/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/skills/emil-design-eng)
- [Find animation opportunities](https://github.com/emilkowalski/skills/tree/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/skills/find-animation-opportunities)
- [Improve animations](https://github.com/emilkowalski/skills/tree/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/skills/improve-animations)
- [Choreography](https://github.com/emilkowalski/skills/tree/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/skills/choreograph)
- [Emil Kowalski on Web motion](https://github.com/emilkowalski/skills/blob/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/skills/animate/SKILL.md)
- [Emil Kowalski on Expo motion](https://github.com/emilkowalski/skills/blob/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/skills/animate-expo/SKILL.md)
- [Animation review standards](https://github.com/emilkowalski/skills/blob/f2a50de0df80919bea4a498af1c7d2b38bce5ebf/skills/review-animations/STANDARDS.md)
