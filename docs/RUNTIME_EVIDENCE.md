# Runtime evidence

## Current state

The modelled game build is AFNM **0.7.27-4a77660** (`afnm-types` 0.7.27). This is static source evidence, not a live-client test. The [mechanics contract](MECHANICS_PARITY.md) describes where CraftBuddy matches or approximates it.

```bash
bun run runtime:oracle
bun run runtime:extract
bun run runtime:grep -- 'Turbid Qi|disableAtMaxStacks|consumedPills'
```

The current extraction key is `2657235904-1798707376907` under `tmp/installed-game-runtime/`. Sections 1–23 cite the 0.7.23 extraction `2041467513-1796072486952`; section 24 cites the current one. **G** is `dist-electron/Game.js` in that extraction. `G@` citations are zero-based JavaScript string offsets (minified symbols and positions move between builds). Readable source citations are relative to the reference copy `non-minified-code-v0_7_20/`; the installed bundle wins on differences. Section numbers retained below are used by tests and benchmark contracts.

## 1. Native auto-use

### 1.1 Pre-technique dispatch

The technique control applies the selected items through the normal item reducer before dispatching its technique. Direct technique dispatch does not invoke auto-use. Training still applies the item but suppresses inventory removal whenever `trainingMode !== undefined` (`screens/crafting/ActionList.tsx:60–108,190–241`; current callback `G@18727395`). `consumedPills` lives on the crafting slice and resets after each turn (`store/slices/crafting/turnHandling.ts:313`).

### 1.2 Selector order

If enabled, spend at most `floor(pillsPerRound) - consumedPills`. At step 0, stable-sort reagent slots first; later, skip reagents. Sum inventory stacks by name and subtract already-selected units. Check the per-craft `maxCount` against prior and already-selected uses, evaluate the slot rule with its item buff bound as `selfEffectBuffName`, and skip already-satisfied effects. Skip a slot that exceeds cumulative toxicity and continue to the next slot (`util/getAvailableCraftingAutoUseItems.ts:114–188`). Current selection also checks reagent realm (§22).

## 2. Termination and Wait

The game resolves at stability ≤ 0 or when both bars reach their actual caps; no manual Finish and no five-band shortcut. Both bars clamp at the finish flats (`util/craftingUtils.ts:720–738`, `store/slices/crafting/turnHandling.ts:238–265`). The roster appends Wait with known masteries (`screens/crafting/ActionList.tsx:49–51,155–161`); base Wait costs 10 stability and no Qi, and advances a normal turn (`data/crafting/waitAction.ts:1–20`). Use that technique, not a synthetic finish action.

## 12. Band rewards

Widths start at the recipe target and grow by 1.3× (floor each new width). Each bar has guaranteed bands and a chance for the next one. Completion zero fails; one completion band gives basic, one of each gives perfect, and two of each on a sublime-capable recipe gives sublime (`util/craftingUtils.ts:24–46`, `util/craftTier.ts:1–25`).

### 12.1 Stacks

The stack-result path adds 20% of base stack count per extra perfection band, with baseline 1 for perfect or 2 for sublime. Completion past the tier gate does not increase this reward (`util/craftingUtils.ts:150–163`, `screens/crafting/CraftingScreen.tsx:548–646`).

### 12.2 Harmony augment

The sublime quality path can assign positive `harmonyAugment.quality` from perfection past band 2; it does not pay for extra completion on this path (`screens/crafting/CraftingScreen.tsx:454–463,580–604`).

### 12.3 Material refund

For sublime-capable crafts, refund percentage is `(completionBands - 1) * 20`, bounded to `[0, 80]`; the fifth band is the last with added refund. This is independent of extra perfection and is not a finish rule (`G@18893868`; `screens/crafting/CraftingScreen.tsx:465–499`).

## 17. Action phases and harmony

### 17.3 Execution and buff ticks

Save the pre-action buff names. Pay toxicity, droplets and buff cost, capture success chance, execute effect masteries, recompute and pay Qi/stability, then roll success once for all technique effects. On failure, still report payment and run the turn. Cooldowns and type-specific/ordinary ticks for **pre-action names** precede harmony, condition advance and cleanup. A new name does not tick immediately; a refreshed held name does (`store/slices/crafting/craftingSlice.ts:198–235`, `store/slices/crafting/craftingActions.ts:582–792`, `store/slices/crafting/turnHandling.ts:155–236`).

### 17.5 Returning Cycle

Charge size is fixed at `max(1, starting raw maxpool * 0.1)`. Reported Qi payment accrues even on failure. Drain 3 harmony and 30% of charge size in Qi per held charge per action; the direct drain does not count as payment or emit a pool-spent trigger. Stabilize drains first, then clears charges for +10 harmony and +5 Returned Precision stacks per charge, retaining the partial remainder. Existing Precision (+1 crit point/stack) ticks before the release; new stacks neither tick nor affect the release action (`harmony/returningCycle.tsx:20–132`; original 0.7.17 `Game.js` bytes 318992–319082).

## 19. Resources, conditions and stack events

- **Resource ordering:** stability applies signed deltas before final clamp/floor, including temporary overdraft and overflow. Qi clamps on application and dispatches the realized delta, including zero, in the requested direction. Payment appliers dispatch synchronously before the success roll. See `store/slices/crafting/craftingEffects.ts:40–142,604–675`, `craftingActions.ts:720–792` in that directory, and `turnHandling.ts:213–265`. Original 0.7.19 `Game.js` byte anchors: stability 14930153–14930735, Qi 14935853–14936730, action 14946058–14947800, cleanup 14953475–14953685.
- **Conditions:** percentage gates for completion/perfection/stability read running progress and divide by recipe targets, not current caps. Pool and named-buff gates use the supplied frame (§23). Positive discordance takes precedence over the whole queue: choose neutral unless the first draw is below discordance, then extremes with probability `0.18 / discordance`, otherwise mild positive/negative with positive share `0.5 + 0.25 * harmony / 100` (`util/craftingUtils.ts:504–582`, `store/slices/crafting/turnHandling.ts:50–153`).
- **Stacks and triggers:** stack events are `stackGained.<name>` and `stackLost.<name>`. Gains report requested floored addition even at cap; losses report actual removal. Technique/item create with negative stacks is not explicit consumption. Nonpositive held buffs can still tick/fold but have no injected counts and cannot listen for triggers. `modifyBuffGroup` matches exact name or type and applies normal stack mutations; highest/lowest keep the first tie (`store/slices/crafting/craftingEffects.ts:445–602`, `store/slices/crafting/craftingActions.ts:227–293,515–580`, `store/slices/crafting/craftingTriggersImpl.ts:64–105`, `util/craftingUtils.ts:250–276`).

## 20. Effect and stat contracts

- **Interceptors and crit:** technique scope handles technique/mastery effects; resource scope handles bar, stability, max-stability, Qi and toxicity applications. Positive held owners only, first matching interceptor per owner, floor each multiplication, guard re-entry. Stock Han prevents a bounded number of stability losses through its resource interceptor; Su modifies eligible technique bar effects. Positive bars, including buff/item applications, can crit before boost. The native overcrit helper rolls RNG; search uses an expectation, not the helper. Readable appliers: `store/slices/crafting/craftingEffects.ts:40–141,240–442,604–701`; original 0.7.20 bundle: interceptor `Game.js` character 6521852, crit roll 6508912, Han 13472851.
- **Harmony:** Decree focus: see [§24](#24-afnm-0727-changes). Forge heat band buffs are derived, and the prior band survives heat 1; avoid folding live band stats twice. Harmony buffs add contributions off the base stat, not the buffed total (original 0.7.20 `Game.js` chars 6494337,5400290). Reaction cost reductions use the normal channels.
- **Other folds:** Completion Bonus contributes +10 `perfectionBoost` per stack (`store/slices/crafting/turnHandling.ts:281–304`). Illume Crucible's seal forces decay and blocks max-stability restoration (`store/slices/crafting/craftingEffects.ts:145–223`, `store/slices/crafting/turnHandling.ts:213–236`).

## 22. Realm and cap gates

Installed 0.7.22 `Game.js` character offsets: `18611275`, `18612354` and `18738119` for reagent realm gating and its auto-use/quick-access callers; `8613176` for quality/custom-threshold cap boost gating. These paths carry forward to 0.7.23. A declared `maximumRecipeRealm` compares realm indices (`any` uses Body Forging). Cap getters take the live `bonusMaximumQuality` sum as argument four. Extra equipped flames feed the live player entity's combined buffs/stats (0.7.22 `Game.js` char 14083134).

## 23. CraftBuddy 7.6 parity corrections for AFNM 0.7.23

These correct the local model; they do not imply the game first introduced the behavior in 0.7.23.

| Finding | Runtime evidence |
| --- | --- |
| Control and intensity masteries multiply per applicable entry (`stat *= 1 + percentage/100`). Live techniques already include construction-time upgrade, pool-cost, stability-cost and success-chance masteries; do not reapply. | `G@9053909`, `G@9054099`; `store/slices/crafting/craftingActions.ts:690–707`, `util/craftingTechniqueFromKnown.ts:50–104` |
| Buff execution builds one entity/progress frame, without technique mastery. Each trigger listener gets its own frame and numeric payload. Named-buff gates read `variables[buff.name]`, so an earlier effect changing stacks cannot change a later named-buff gate in the same frame; owners' `stacks` and internal state are refreshed per effect. Expression gates use `evalExpNoFloor` with `stacks` and `count`. | `store/slices/crafting/craftingActions.ts:124–139,348–405`, `store/slices/crafting/craftingTriggersImpl.ts:87–125`, `util/craftingUtils.ts:504–582` |
| Frames expose `step`/`harmony`, raw and flagged positive buff names, sums per flagged buff type and `unique_<type>` counts; flags replace non-word characters with `_` without changing case. Include current condition, harmony and recipe-condition flags (`Recipe_Condition__<flagged>`). | `G@5608415`; `util/craftingUtils.ts:250–276,467–502`, `util/flag.ts:6–10` |
| A missing scaling stat supplies 1. Expressions support `!`, `**`/`^`, `sqrt` and `sign`. Buff `setState` passes `ignoreFloor`, not a rounded amount. | `util/evaluateScaling.ts:42–149`, `util/evalExpNoFloor.ts`, `store/slices/crafting/craftingActions.ts:295–320` |
| Pill-created buffs get type `Pill`; reagents keep their type. For positive base toxicity, effective pill toxicity is `max(1, floor(base * (1 - min(resistance,90)/100) * (1 + 0.3 * max(0,itemRealm-entityRealm))))`. Inventory availability sums matching stacks across slots (§1.2). | `G@9057799`; `store/slices/crafting/craftingActions.ts:929–937,997–1005`, `util/getEffectivePillToxicity.ts:10–19`, `util/getResistance.ts:1–14` |
| Turbid Qi creates the buff if absent and adds a stack **after** incrementing step when `step >= 100 && step % 3 == 0`, first at 102. Each stack adds 1 flat Qi cost. | `G@16039903`, `G@16045711`; `store/slices/crafting/turnHandling.ts:37–38,313–329`, `data/crafting/turbidQiBuff.ts:8–21` |
| Action gates include first-action-only (step 0), strict `stability > minStability`, max stacks, buff cost, droplets and buff requirement. | `G@18718100`; `screens/crafting/canUseAction.ts:4–53`, `screens/crafting/ActionList.tsx:190–209` |
| The HUD changes `X/Y` denominators to the next threshold (capped by the finish flat); its stability denominator is the decayed maximum. Neither rewrites Redux recipe targets. Stat fold precomputes `maxpool` for the two bar boosts and positive-stack `successChanceBonus` for dependent stats; preserve the signed base success bonus. | `G@18901000`, `G@8618570`; `screens/crafting/CraftingScreen.tsx:945–948` |

Production search uses an analytical distribution, not the native random next-condition helper (`store/slices/crafting/turnHandling.ts:83–153`). Its search and worker changes are documented in [Optimizer design](OPTIMIZER_DESIGN.md#search-and-ordering), not game mechanics.

## 24. AFNM 0.7.27 changes

Offsets are in the 0.7.27 extraction.

| Finding | Runtime evidence |
| --- | --- |
| Crit chance above 100 adds 1.5 points of crit multiplier each, and overcrit above 90 adds 2.5 (earlier builds: 3 and 5). The ratio is probed once through the public `utils.calculateCraftingOvercrit`. | `G@9130825` |
| Completion effects can set `canCrit: false`, as Converging Jade Cauldron does. They take no crit, from a technique or a buff. Perfection effects have no such flag. | `G@7196532` |
| Eccentric Decree compares the bars with `actionStartCompletion` and `actionStartPerfection` after the whole action, so focus flips at most once per action. | `G@9183803`, `G@9185024` |
| A technique played from the action bar is followed by `month/recordCraftingActionUsed` with its name. Auto mode's direct dispatch sends it too. | `G@8851990` |
| In tournament crafts the Perfection cap is unbounded (`Infinity`). Search uses a finite cap 30 bands up. | `maxPerfection.flat` at runtime |
