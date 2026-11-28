# Development

## Setup

Use Bun. Python 3 serves the optional browser harness. No Rust toolchain is required.

```bash
bun install
```

`bun run build` builds the TypeScript worker and mod, and packages `builds/afnm-craftbuddy.zip`. Build outputs are reproducible and uncommitted. Worker source is embedded because `mod://` cannot load ordinary chunks.

## Module map and boundaries

| Surface | Owns |
| --- | --- |
| `src/mod.ts` | Bootstrap, metadata; imports integration for its side effects |
| `src/optimizer/index.ts` | Facade used by integration/UI; workers and tests may import internal modules |
| `src/optimizer/` | Pure state transitions, search and scoring; no runtime, DOM, Redux or settings storage access |
| `src/optimizer/search.ts` | Compatibility facade, `findBestSkill` dispatch and the existing isolated-test surface |
| `src/optimizer/search/` | Focused search helpers and the intact greedy/lookahead algorithms; shared types in `types.ts` |
| `src/optimizer/outcome.ts` | TS bands, conjunctive tiers and auto-finish; UI consumes its projection rather than recomputing thresholds |
| `src/modContent/index.ts` | Polling/session lifecycle, config construction, search and auto-mode wiring |
| `src/modContent/craftStateExtraction.ts`, `modApiProviders.ts` | Runtime normalization and optional provider probes |
| `src/modContent/craftingContext.ts`, `harmonyState.ts`, `configStats.ts` | Craft/recipe context, all harmony-state hydration, effective stats |
| `src/modContent/craftingStoreState.ts`, `craftSession.ts` | Root-state/session helpers and shared integration diagnostics |
| `src/modContent/nativeAutoUse.ts`, `craftStateSignature.ts` | Native item coexistence and live state revisions |
| `src/modContent/recommendationContext.ts` | Settings freshness and cross-step score-cache scope |
| `src/modContent/autoCraftController.ts`, `autoCraftExecutor.ts`, `autoCraftErrors.ts` | Policy/state machine, verified dispatch, typed refusal/recovery |
| `src/modContent/replaySnapshot.ts`, `debugHooks.ts` | Replay serializer and debug export |
| `src/modContent/overlayMount.ts` | React mounting, paint scheduling, HUD geometry |
| `src/ui/`, `src/utils/outcomeSummary.ts`, `src/utils/overlayLayout.ts`, `src/utils/overlayGeometry.ts` | Panels/theme, DOM gesture controller (`src/ui/overlayLayoutController.ts`) and pure presentation/geometry helpers |
| `src/settings/index.ts`, `src/settings/autoCraft.ts`, `src/settings/overlayGeometry.ts` | Persisted settings, presets/config mapping, auto policy/UI state and manual overlay geometry |
| `src/worker/searchWorker.ts` | Background search and its own cache/engine instance |

Dependency direction: integration → optimizer facade/settings/UI/utils; UI → optimizer facade/settings/utils; optimizer → pure utils. `src/utils/outcomeSummary.ts` is the exception that reads the optimizer facade, because it formats `outcomeProjection`. Settings **does** depend on `src/utils/searchGoalPriority.ts` and its own auto-craft policy module. It is not dependency-free.

Inside `src/optimizer/search/`, `config.ts`, `conditions.ts`, `goals.ts` and `cacheKey.ts` own configuration, forecast transitions, goal helpers and cache keys. `scoringContext.ts`, `harmonyScoring.ts` and `scoring.ts` own score inputs and evaluation; `safety.ts`, `ranking.ts`, `unlocks.ts` and `presentation.ts` own survival precedence, ordering, gate detection and result text/projections. `greedy.ts` and `lookahead.ts` consume those helpers. Imports form a DAG and never point back to `search.ts`; only `conditions.ts` owns the mutable condition-transition provider.

The mutable auto-craft lifecycle remains beside the polling loop intentionally: splitting it would require threading a live view through many stateful closures, not a neutral file move. Harmony selection/hydration already have their own modules; another context wrapper would add indirection.

## Runtime adapter

Normal reads use `window.modAPI?.subscribe?.()` / `getGameStateSnapshot?.()`. Direct store access is reserved for synchronous dispatch observation; hook payloads provide context, structural DOM `X/Y` reads recover missing visible progress, then caches support mid-craft restoration. English labels are not the primary craft-open signal: root state checks the recipe screen plus a live crafting slice. Compact HUD values such as `31K` need reconciliation with exact non-overcraft caps.

Harmony is **player-selected**, with `recipe.harmonyTypeOverride` as the forced case. Missing subsystem state stays missing rather than being inferred from item kind; forge heat alone has verified native-variable/buff mirrors. Hydration/cloning/replay must preserve every known variant, especially Cycle's fixed starting charge size. Lost Echo/Decree clone fields previously reset their state machines on every poll.

### Native helpers: availability is not adoption

Condition transitions, known-technique resolution, completion-bonus naming, action prechecks, cap getters and max toxicity have guarded native paths. `getMaxCompletion` / `getMaxPerfection` receive the live `bonusMaximumQuality` sum as their fourth argument (`src/modContent/qualityCap.ts`); a three-argument call silently loses raised caps.

CraftBuddy has no native action-cost wrapper; costs are locally simulated. Native `getActionCost` is an individual preview, not the finalized mastery-aware payment oracle requested in [API requests](API_REQUESTS.md). Likewise, declaration/probe presence for condition/stat helpers is not proof that a production path calls them. Native scaling is deliberately not used inside search because a live provider can disagree on hypothetical future-state variables.

`onReduxAction` runs during the reducer; read-only observation there avoids nested-dispatch hazards. The overlay mounts through `overlayMount.ts`. The settings also register as a native options screen through `modAPI.gameData.registerOptionsUI` (on `gameData` in the installed bundle, despite the published types); both views share one settings store via `subscribeSettings`. Top-level `modAPI.injectUI` is available but unused. Localization through `actions.addTranslation` and a native overlay host are candidates, not completed migrations.

The settings dialog portals into CraftBuddy's overlay, not the document body: MUI's sibling hiding must not mark the game controls `aria-hidden` or inert while native auto-use automation is running. MUI retains focus trapping/restoration and Escape-to-close; the dialog explicitly accepts pointer events despite the overlay's pass-through host.

Every host hide (including panel visibility changes, polling transitions and craft end) synchronously unmounts the overlay root, releasing the settings dialog and its focus trap even when the host lacks `flushSync`. Any remaining overlay focus is blurred after modal cleanup; focus already on the game is preserved. Reshow creates a fresh root, so settings is closed and disclosures reset.

### Overlay layout

Automatic layout retains HUD avoidance. Drag the panel header to position it, or use the bottom-left grip to resize around its top-right anchor. Manual layout survives polling, hide/show and reload; moving alone leaves height content-sized. Double-click a non-interactive part of the header or use the settings reset control to return to automatic layout. Escape cancels an active gesture.

The separate localStorage key `craftbuddy_overlay_geometry` stores versioned user intent, not viewport-clamped output: reducing the resolution keeps the panel in bounds, and returning to a larger resolution restores the saved geometry. `src/utils/overlayGeometry.ts` owns pure bounds/drag/resize math; `src/ui/overlayLayoutController.ts` owns pointer capture, frame-coalesced style updates and viewport changes. The harness `?scene=game` uses that same controller with the real window size and optional `tmp/game-assets/crafting-fusion.webp` background (dark gradient fallback).

The panel header is fixed and the body scrolls, so the drag handle and resize grip stay reachable at any height. Controls inside the header (status, Auto/Stop, settings) never start a drag (`OVERLAY_NO_DRAG_SELECTOR` in `src/ui/overlayInteraction.ts`).

### Typography and text size

The UI bundles its own fonts (`src/ui/fonts/`, inlined into `mod.js` as data URLs) under CraftBuddy-specific family names, so the game's fonts are never overridden: Inter for all functional text, Marcellus only for the brand title. Text sizes go through `tokens.type.*` / `fs(px)` in `src/ui/theme.ts`, which multiply by the `--craftbuddy-text-scale` CSS variable that `ThemeProvider` sets on the document root from the `uiTextScale` setting; that way portalled tooltips and the dialog scale with the panel.

### Automation

- Re-read the live revision immediately before dispatch. `stale` means recalculate; `unverifiable` means pause and dispatch nothing. The signature includes resources (including Qi droplets), conditions/queue, buffs, cooldowns, inventory, harmony/state digest, roster and consumed pills.
- Native auto-use executes **before** each technique in the game's UI handler. When active, click that control; direct technique dispatch would skip the loadout. Covered items are withheld from CraftBuddy, and unknown slot conditions conservatively assume native consumption.
- `craftingAutoUseEnabled === false` disables the loadout. `consumedPills` is on the crafting slice. Training uses definedness (`trainingMode !== undefined`), so applying an item without inventory removal is expected.
- Item settlement is distinct from a technique state advance. On timeout, a changed signature resumes; unchanged state resends once; unreadable state never retries. Repeated rejection leaves a recoverable armed pause until a real craft change.
- No manual Finish exists. Automation stops without input on an `autoResolved` result or when `outcomeProjection.willAutoFinish` is true, stops with an explanation on `blocked`, and otherwise keeps playing real techniques while `live` even after goals are met. Completion is predicted from that search result, not observed from the game. Resolved panels use the outcome projection tier to distinguish failed outcomes from success. Policies: `techniquesOnly` ("Pause before craft ends": pauses before a technique whose result auto-resolves the craft), `allowCraftEnding` ("Allow craft-ending techniques") and `includeItems` ("Also use quick-access items", stepping down to `allowCraftEnding` while native auto-use is active). Stored v6 ids `techniquesAndFinish`/`fullActionSpace` migrate on load.

## TypeScript and build conventions

Strict TypeScript with `noUnusedLocals` and `noUnusedParameters`, type-only AFNM imports where appropriate, `unknown` plus narrowing at runtime boundaries, and optional chaining for drift-prone APIs keep failures localized. Delete dead declarations rather than suppressing unused checks; reserve `_` parameters for required signatures. Globals belong in `src/global.d.ts`. Formatting follows `.prettierrc` (single quotes, trailing commas, LF). React/ReactDOM/MUI/MUI Icons are game externals in `webpack.config.js`; avoid bundling second copies.

## Validation matrix

Choose checks by the changed surface. This is the shared iteration/hand-off/release matrix; focused suite selection for optimizer work lives in its skill.

| Change | Iterate | Hand-off | Release |
| --- | --- | --- | --- |
| Docs/skills | `bun run docs:check` | Same after final edit | Included in `release:validate` |
| TS behavior | Focused Jest, `bun run typecheck` | Typecheck + `bun run test`; build if shipping/runtime code changed | `bun run release:validate` |
| Optimizer ranking | Focused search/replay/simulation test; before/after replay evidence | Full tests + `bun run optimizer:bench:gate`; neutral refactors compare `optimizer:digest` | Release gate |
| Mechanics | Regenerate `optimizer:transition-corpus`, inspect diff; focused transition tests | `transitionCorpus.test.ts`, full tests + `optimizer:bench:gate` + build | Release gate |
| Runtime/automation | Oracle/targeted bundle grep; relevant extraction, signature, native-auto-use, controller/executor suites | Typecheck + full tests + build; runtime evidence for changed assumptions | Release gate + relevant runtime checks |
| UI/settings/harness | `bun run ui:harness:build`, harness screenshots; pure helper tests | Typecheck + tests + harness build; short viewport and affected states | Release gate + harness build |
| Packaging/dependencies/check scripts | Focused script tests; typecheck | Production build + harness build for dependency changes; docs checks | Release gate |

`release:validate` runs typecheck, Jest, the benchmark contracts at fixed work (`bun run optimizer:bench:gate`), production build and docs checks; CI runs the same steps. Fixed work gives each preset a node budget instead of its wall-clock budget, so contract results depend on the code, not on machine speed or load. `bun run optimizer:bench` without `--fixed-work` measures the real time-limited presets; run it without competing load. Publishing order and commands live only in `.agents/skills/craftbuddy-release/SKILL.md`.

### Test/evidence details

- Jest matches `.test.ts` in a Node environment, not `.tsx`; pure presentation helpers get unit tests, layout gets harness screenshots. Full simulations take several minutes.
- A multi-turn recommendation report deserves a simulation or exported replay, not just a single-score assertion. Test both guaranteed survival floors and actual failure transitions; their known divergence is not repaired by an EV test.
- The transition golden is generated from `src/__tests__/fixtures/differentialCorpus.ts` into `src/__tests__/fixtures/transition_corpus.json`. It pins TypeScript behavior, not game fidelity; runtime evidence remains authoritative.
- `bun run optimizer:parity` runs focused Jest mechanics/transition suites serially; it does not regenerate the golden or replace the full suite.
- Keep the seeded random harmony pool stable; cover new harmonies with explicit matrices instead of silently remapping old random inputs.
- For neutral refactors/performance work, record `bun run optimizer:digest -- --out tmp/baseline.json` before editing, then compare with `bun run optimizer:digest -- --compare tmp/baseline.json`. It fixes node budgets and gives time a nonbinding ceiling. Ordinary presets stop on the clock too, so equal sliders do not guarantee identical work or recommendations.
- Run wall-clock benchmarks separately from CPU-heavy checks. Preserve runtime-evidenced contracts rather than tuning scoring constants to pass them. Historical measurements and reproduction commands are in [Engine decisions](ENGINE_DECISIONS.md).
- `window.craftBuddyDebug.exportOptimizerReplaySnapshot()` supplies runtime-shaped techniques/masteries, buff definitions/internal state, harmony plus provenance, context, current turn, bounded history and auto state. Prefer a complete export in `src/__tests__/__fixtures__/replay-snapshots/` to a hand-shaped approximation; test through the production serializer/reviver.
- `bun run docs:check` scans tracked Markdown (including skills) for local links/path references and checks changelog version/Workshop size. `node --test scripts/docs/checks.test.js` exercises the checkers themselves.

UI harness commands and installed-client escalation are in the UI/runtime skills. Static bundle inspection does not certify a live UI smoke test.
