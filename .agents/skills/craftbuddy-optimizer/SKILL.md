---
name: craftbuddy-optimizer
description: Use for changes to crafting transitions, scoring, recommendation quality, replay regressions, or optimizer performance.
---

# Optimizer work

1. Read [Optimizer design](../../../docs/OPTIMIZER_DESIGN.md) and the affected [mechanics contract](../../../docs/MECHANICS_PARITY.md).
2. Reproduce with a focused transition or a multi-turn replay. Check transition and score inputs before tuning ordering. For performance-only work, capture a fixed-work baseline first.
3. Use the [validation matrix](../../../docs/DEVELOPMENT.md#validation-matrix) for golden, replay and benchmark checks. Compare scores and survival flags as well as top moves.
