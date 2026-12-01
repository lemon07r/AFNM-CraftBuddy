---
name: craftbuddy-ui
description: Use for overlay and settings work, screenshots, harness fixtures, HUD overlap, and layout regressions.
---

# UI work

1. Read the [overlay integration rules](../../../docs/DEVELOPMENT.md#overlay-integration) before touching layout, portals, theme or native options.
2. Run `bun run ui:harness:build` and `bun run ui:harness:serve`. Read `agent-browser skills get core` for CLI help. Open `http://127.0.0.1:4173` with `agent-browser --session <name>` and use that session for all interactions.
3. Pick the affected state in `scripts/ui/agent-browser-harness.tsx`. Check normal and short actual viewports; use the boxed `?scene=gamehud` only for HUD overlap and `?scene=game` for drag/resize. Capture affected panel and settings states, then run `agent-browser --session <name> close`.
4. Run the [validation checks](../../../docs/DEVELOPMENT.md#validation-matrix). Escalate installed-game questions to the runtime skill.
