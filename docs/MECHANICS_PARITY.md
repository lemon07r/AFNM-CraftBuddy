# Mechanics parity

Current model for AFNM **0.7.27**. [Runtime evidence](RUNTIME_EVIDENCE.md#current-state) is authoritative; this page separates model contracts from approximations.

## Execution contract

1. Check cooldown, first-action-only (step 0), strict stability minimum, max-stack disable rules, buff requirement/payment, droplets and other resource gates.
2. Pay toxicity, droplets and buff costs. Capture success chance after those effects.
3. Run effect masteries, even on failure. Recompute and pay Qi and stability, then apply effects on the shared action-success branch.
4. Resolve action triggers and then type-specific/ordinary effects for **pre-action buff names**. New names do not tick immediately; refreshed held names do.
5. Resolve harmony with reported payment, advance conditions and clean up. Increment step; Turbid Qi adds one stack (+1 flat Qi cost each), creating the buff if absent, when `step >= 100 && step % 3 == 0` (first at 102).

- **Masteries:** control/intensity multipliers compound per entry. Live technique construction already applied upgrade and static cost/chance masteries; extraction does not reapply them. Keep signed `successChanceBonus`.
- **Resources:** stability stays signed until cleanup, so 1 − 10 + 7 ends at 0, not 7. The projection cleans each outcome before averaging. Qi cost/restore clamps on application and dispatches the actual delta, even zero, in the requested direction. Reductions and penalties have separate channels; negative stability effects use the stability cost channels, not payment-only modifiers. Positive gains use their boosts. The seal blocks positive max-stability restoration and forces decay.
- **Frames:** buff/trigger scopes start with pre-mastery variables and live Qi, stability, toxicity and bars. Each buff execution and each trigger listener takes its own snapshot; a named-buff gate in that frame cannot see a stack change from an earlier effect in the same frame. Owner variables, `stacks` and internal state overlay the scope per effect. Expression gates use unfloored evaluation with `stacks` and `count`; bar/stability percentage gates compare running progress with recipe targets.
- **Variables:** positive stacks expose raw and flagged names, totals by flagged buff type and `unique_<type>` counts. `flag()` replaces non-word characters with `_`, preserving case. `step` and `harmony` are always present in effect frames, alongside applicable condition (`Condition__Harmonious`), harmony (`Harmony__Forge_Works`) and recipe-condition (`Recipe_Condition__<flagged>`) flags. Buff stat equations use the stat fold, not the effect scope.
- **Scaling:** missing stats default to 1; empty expressions read as zero; expressions include `!`, `**`/`^`, `sqrt` and `sign`. Buff `setState` is unfloored; keep nested multipliers, item and room scaling, and internal-state writes. `isItem` scales by `1 + itemEffectiveness / 100` (neutral is 0).
- **Buffs:** `stackGained.<name>` reports requested floored gain and `stackLost.<name>` reports bounded removal. Negative technique/item create is not consumption. Nonpositive held buffs still tick/fold but do not inject counts or listen for triggers. `modifyBuffGroup` matches exact name or type; highest/lowest use stable ties. Track buff definitions and internal state through extraction, caches, replay and worker transport.
- **Crit/interception:** positive bars, including buff/item bars, can crit before the boost. Search computes crit/overcrit expectation; the native helper rolls RNG. Excess crit chance converts at the ratio probed from the game, falling back to 1.5 points of multiplier per excess point (2.5 for overcrit). Completion effects with `canCrit: false` never crit. Refinement bonus is technique-effect only; cycles advance at the first positive application with a new action ID. Interceptor scopes distinguish technique/mastery effects (Su) from resource applications (Han); first match per held positive buff, floor each multiplication and guard re-entry. Buff triggers use numeric payloads and a per-trigger/owner re-entry guard.
- **Items:** only pill-created buffs get `buffType: 'Pill'`. Positive base pill toxicity becomes `max(1, floor(base * (1 - min(resistance, 90)/100) * (1 + 0.3 * max(0, itemRealm - entityRealm))))`, using realm indices. Inventory sums matching stacks across slots; reagents obey `maximumRecipeRealm`.
- **Conditions:** positive discordance overrides the forecast queue. After the non-neutral draw, extremes have probability `0.18 / discordance`; the mild positive share is `0.5 + 0.25 * harmony / 100`. Search uses an analytical distribution, not the game's random provider.

## Outcomes and harmony

`outcome.ts` decides tiers, bands and auto-finish for both UI and search. Reaching both actual bar caps or stability ≤ 0 resolves a craft; hitting a goal alone does not. No manual Finish exists. Wait is appended if missing from the live roster; its base version spends 10 stability and advances a turn. Extra band rewards are independent after the tier gate ([runtime reward evidence](RUNTIME_EVIDENCE.md#12-band-rewards)).

Use Redux `recipeStats` targets, not visible next thresholds or decayed maximum stability. Pass the live `bonusMaximumQuality` to the native cap getters; the game gates it by recipe. Completion Bonus contributes +10 Perfection Boost per stack once. Dependent stat folds use buff-folded maxpool for bar boosts and positive-stack success chance contributions for other stats.

Harmony is selected by the player unless the recipe overrides it. Preserve all nine hydration variants. Derived live buffs must not double-count modifiers when corresponding state is known.

| Harmony | Model detail |
| --- | --- |
| Forge Works | Heat 4–6 adds half of base control/intensity; 2–3 lowers control, 7–9 lowers intensity. At heat 1 retain the prior heat band. |
| Alchemical Arts | Charge/reaction state; recognized Reaction modifiers replace the stale live buff. Qi/stability reductions use the usual cost channels. |
| Inscribed Patterns | Colour block progression and invalid-colour stack halving. |
| Spiritual Resonance | Mismatch costs 9 harmony and 3 stability, except pending switch. |
| Formless Way | Harmony stays fixed at 33. |
| Enhancing Echo | Attunement affects Qi and stability costs. |
| Eccentric Decree | Focus is judged once per action, against the bars as they were when it started ([§24](RUNTIME_EVIDENCE.md#24-afnm-0727-changes)). Focused gain adds 5 harmony; stray gain costs 15 harmony and 15 Qi. Focus adds half of the relevant base stat. |
| Captivating Cadence | Alternating types build the chain; repeating clears it and costs harmony and max stability. |
| Returning Cycle | Fixed starting charge size, reported payment even on failure, drain before Stabilize release. New Returned Precision stacks do not tick or improve the release action. See [Cycle evidence](RUNTIME_EVIDENCE.md#175-returning-cycle). |

## Known gaps

- **Expected state is not a roll prediction.** Search does not track full branch-local buffs, crit-cycle counters or triggers. `actionResolved.succeeded` is the captured probability. Uncertain crit/failure side effects are not projected. Survival floors/odds describe the model's turn-local stability projection, not a guarantee about runtime branches.
- **Han is certainty-only.** Uncertain losses stay charged and do not spend uses. Saving a use can overestimate later survival, so this is not a conservative bound. Optional interceptor side effects also require certainty.
- **Payment listeners.** The ordered companion path dispatches payment listeners before effects; outside it the simulator can defer them. The game dispatches synchronously at payment ([§19](RUNTIME_EVIDENCE.md#19-resources-conditions-and-stack-events)).
- **Buff frames and effects.** A listener gets current resources and buff aliases, but not a complete live refold of all non-crit stats. Some game expression coercions, unknown effects, technique-level listeners and multi-target random `modifyBuffGroup` are not modelled.
- **Decree.** Focus is judged on expected gains. It cannot reproduce discrete rolls.
- **Forecast and integration.** Future custom discordance changes are not projected (root snapshot). HUD/cap recovery and native slot conditions have guarded fallbacks; unknown native slot rules conservatively assume consumption. Search does not simulate the game's full future auto-use sequence.
- **Scope.** Search values finished rewards but does not simulate post-craft augments, inventory payouts or combat.
