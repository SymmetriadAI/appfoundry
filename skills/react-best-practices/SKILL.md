---
name: react-best-practices
description: Check render, state, data loading, and bundle cost in the React portions of the selected target.
---

# React implementation review

Apply this review to React code already in the selected target, including Next.js where present. Check the target manifest, imports, and project patterns before interpreting advice. Start independent data requests together when dependencies allow it. Keep repeated reads and subscriptions scoped to the active view. Derive display data from a single source and cancel or ignore results after navigation or input changes. Group work around the action that triggered it so background updates retain drafts and focus.

Review the size and work of the main interactive path. Defer expensive optional code until it is needed. Check long lists or frequent updates with representative data and use the existing profiler, lint, or performance script when one is useful. For a fix, compare the affected action against the observed failure or budget and preserve the same user-visible result.

[External reference · Vercel React Best Practices](https://github.com/openai/plugins/blob/main/plugins/vercel/skills/react-best-practices/SKILL.md)
