# CraftBuddy

Use Bun. The `afnm-types` pin in `package.json` identifies the modelled game build. Treat the installed game as authoritative over declarations, tests and prose.

1. Load only the skill that fits the task:
   - [Optimizer](.agents/skills/craftbuddy-optimizer/SKILL.md): transitions, ranking, performance.
   - [Runtime](.agents/skills/craftbuddy-runtime/SKILL.md): ModAPI, live state, automation.
   - [UI](.agents/skills/craftbuddy-ui/SKILL.md): overlay, settings, browser harness.
   - [Release](.agents/skills/craftbuddy-release/SKILL.md): versioning, packaging, publishing.
2. Use the [module map](docs/DEVELOPMENT.md#module-map) to find the owning layer. Keep game access out of the optimizer and use `techniqueDisplayName()` for labels, internal `name` for lookups.
3. When behavior changes, update its contract or user docs. Run the [validation matrix](docs/DEVELOPMENT.md#validation-matrix) for the changed surface.
4. Move scoring constants, heuristics and benchmark contracts only on game evidence or a reproduced bug, never to make a check pass. Refactors and performance work must leave `bun run optimizer:digest -- --compare <baseline>` unchanged.

Use strict TypeScript and `.prettierrc`. Keep generated output and local game files uncommitted. Use conventional commit prefixes (`fix:`, `perf:`, `docs:`, `chore(release):`).
