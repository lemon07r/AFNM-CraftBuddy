# Development

Use `bun install`. `bun run build` bundles the TypeScript mod and inline worker, then writes `builds/afnm-craftbuddy.zip`. The TypeScript target is ES2020. Python 3 serves the optional UI harness. Generated output stays uncommitted.

## Module map

| Surface | Owns |
| --- | --- |
| `src/mod.ts`, `src/modContent/index.ts` | Mod bootstrap, polling, session lifecycle and orchestration |
| `src/modContent/` | Runtime extraction, guarded ModAPI, replay, worker client and verified auto-craft dispatch |
| `src/optimizer/index.ts`, `src/optimizer/` | Integration facade and pure state transitions, outcome and search; workers and tests can import internals |
| `src/optimizer/search/` | Greedy/lookahead, configuration, conditions, cache keys, ranking/scoring and presentation |
| `src/worker/searchWorker.ts` | Background search session and local cache |
| `src/ui/`, `src/settings/`, `src/utils/` | Overlay/settings, persistent config and pure presentation/geometry helpers |

## Runtime adapter

- Use guarded `subscribe()`/`getGameStateSnapshot()` for normal reads; use reducer-time `onReduxAction` for read-only observation. Hook payloads, structural DOM reads and caches cover missing live fields. Never replace authoritative recipe targets with HUD denominators. See [mechanics contracts](MECHANICS_PARITY.md).
- Known technique resolution, completion-bonus naming, action prechecks, quality caps and max toxicity have guarded native paths. Native `getNextCondition` rolls RNG and is not used in search. Native scaling/stat declarations and diagnostic probes are not evidence of hypothetical-state safety or adoption. Costs are simulated locally.
- Re-read the live revision immediately before dispatch. Stale means recalculate; unverifiable means pause. Active native auto-use requires the technique's UI control, not direct dispatch. On state-advance timeout, changed state resumes, unchanged state retries once, and unreadable state does not retry. Item settlement is separate from technique advancement. See `src/modContent/autoCraftController.ts` and `src/modContent/autoCraftExecutor.ts`.

### Upstream API requests

- A finalized Qi/stability payment preview after setup and effect masteries. `getActionCost` previews an individual cost, not that execution result.
- A documented pure scaling contract for hypothetical states, independent of live game state.
- A normalized crafting consumable preview and stable auto-use slot/rule contract, including self-effect references and per-craft limits. Unknown rules currently withhold potentially duplicate item actions.

## Overlay integration

The overlay has its own mount (`src/modContent/overlayMount.ts`); `gameData.registerOptionsUI` registers the native options view. Both share the settings store. Top-level `injectUI` exists but is unused. Portals stay in the overlay so MUI does not hide the game's controls from accessibility or native auto-use; hiding the overlay unmounts the dialog and releases focus synchronously.

`src/utils/overlayGeometry.ts` computes bounds; `src/ui/overlayLayoutController.ts` handles gestures and viewport updates. Save manual geometry intent, not clamped pixels. The header stays fixed while the body scrolls. Preserve pointer pass-through outside interactive controls. The harness `?scene=game` uses the production controller and real viewport; `?scene=gamehud` simulates a boxed HUD.

Use `tokens.type.*` / `fs(px)` in `src/ui/theme.ts` so text size scales the panel, dialog and tooltips. Inter serves functional text; Marcellus serves the title. Import MUI only from `@mui/material` and `@mui/icons-material` roots: `webpack.config.js` maps them to game externals, but subpaths can bundle a second, incompatible theme context. The harness alone cannot reveal that mismatch.

## Validation matrix

| Change | Checks |
| --- | --- |
| Docs/skills/checkers | `bun run docs:check`; Prettier on touched files, respecting `.prettierignore` |
| TS behavior | Focused Jest checks, then `bun run typecheck` and `bun run test` |
| Mechanics | `bun run optimizer:transition-corpus`, inspect the golden diff, then `bun run test -- transitionCorpus.test.ts`; `bun run optimizer:parity` runs focused mechanics suites without regenerating |
| Ranking | A replay or multi-turn simulation, then `bun run optimizer:bench:gate`; preserve evidence-backed contracts |
| Neutral performance/refactor | Capture `bun run optimizer:digest -- --out tmp/baseline.json` before editing; compare with `bun run optimizer:digest -- --compare tmp/baseline.json` |
| Runtime/automation | Targeted [bundle evidence](RUNTIME_EVIDENCE.md#current-state), relevant integration tests and production build; live test only if needed |
| UI/settings | Pure helper tests and the UI skill's harness workflow; test affected states and a short viewport |
| Shipping changes | Production build; also rebuild the harness after UI/dependency changes |

`bun run release:validate` runs typecheck, Jest, fixed-work benchmark contracts, production packaging and documentation checks. The fixed-work gate uses node budgets with a 120-second guard; reaching the timed frontier fails that gate. `bun run optimizer:bench` measures ordinary wall-clock presets; run it without competing load.

Jest runs `.test.ts` in Node; exercise layout and interaction in the browser harness. The transition golden pins TypeScript behavior, not game fidelity. For integration or optimizer regression reports, export a snapshot during the craft with Ctrl+Shift+Y and use the production serializer/reviver in regression tests.

`bun run docs:check` runs checker tests, checks tracked Markdown paths and checks package/changelog versions, Workshop BBCode/size, skill frontmatter and documented Bun scripts. Static bundle and harness checks do not certify a live-client smoke test.
