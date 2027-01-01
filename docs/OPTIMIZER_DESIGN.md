# Optimizer design

The TypeScript optimizer searches normalized hypothetical craft states, without game, DOM or settings storage access. Integration and UI use `src/optimizer/index.ts`. See [mechanics contracts and gaps](MECHANICS_PARITY.md) and [measured trade-offs](ENGINE_DECISIONS.md).

## Outcome and goals

`src/optimizer/outcome.ts` owns bands, tiers and auto-finish. Band widths grow by 1.3×: cumulative thresholds are roughly 100%, 230%, 399%, 619%, and 904% of the recipe target. A score cannot use excess on one bar to buy a tier that the other bar has not reached. Basic is a finished floor, not a live checkpoint if the target is perfect or sublime.

- `overcraftAmbition` values extra bands per bar after the tier is secured; off retains conjunctive extras. `perfectionBandGoal` may raise the effective goal up to the cap. `completionBandCeiling` limits the value of extras, never below the tier requirement. Zero means automatic. Priority bias changes weights, not tier gates.
- Precompute band goals for a search and carry the ambition settings through scoring, cache scope and recommendation freshness. Budgets affect freshness, not score meaning.
- `autoResolved` means the craft is terminal, `blocked` means no legal action, and `live` means play can continue. Goal achievement is independent. Search scores craft-ending successors with the finished scorer and never adds a Finish pseudo-action.

## Search and ordering

`findBestSkill` selects greedy or lookahead. Lookahead uses iterative deepening, adaptive beam width and transposition reuse. It retains the last completed pass and can exit early when the leading move stays stable with a clear margin. After deepening, the **finish probe** spends the last 40% of the budget playing up to six contending first moves to the end of the craft, with a beam that widens from 1 to 16 lines. A depth-limited leaf has to guess what leftover Qi and Stability are worth; a finished line has already spent them. The best finished line leads only if it wins by ten tie windows, and a move that may end the craft early only overrules safe ones once every safe contender was played out exactly. A move whose failed success roll ends the craft never overrules one that cannot fail, because finished scores are averages. The beam drops lines another line beats on every resource, then keeps the best by payout plus leftover resources, by payout alone and by setup. What is left of the last plan is replayed each turn, so a good plan is kept until a better one turns up.

Candidate ordering evaluates legal post-states; the goal-unlock heuristic keeps enablers in the beam and exposes `setupFor` in the recommendation.

- Techniques consume depth; non-turn-consuming root items keep the same depth and condition. The default forecast window is three. Search uses analytical condition probabilities rather than the live RNG helper. Queue tails outside the remaining horizon do not branch; cache keys truncate the same suffix.
- Node budgets count cache-miss expansions. The per-call table stores score and best move; the principal variation follows those moves, with a greedy fallback on misses. The cross-step table is scoped to targets, caps, stats, roster and score settings and publishes completed frontiers. A shifted condition queue limits reuse after a real turn.
- Termination checks use node and wall-clock budgets. Reproducible comparisons need fixed nodes, a nonbinding clock and matching worker partitioning. In presets, the node count is the quality target and the time limit catches slow PCs and big rosters; a wider beam can buy fewer completed turns at the same work.

## Scoring and survival

- Rank conjunctive tier/shortfall first, then tier-gated extra bands, buff value and resource runway. Runway estimates cover both bars using productive move rates rather than counting one dual-bar move twice. Overshoot and terminal shortfall penalize waste; resources break close ties once goals are met.
- Live leaves value guaranteed extras, while terminal scores can credit bonus-roll fractions. Extra-band weights reflect [runtime rewards](RUNTIME_EVIDENCE.md#12-band-rewards). Established subsystem quality terms remain; there is no new flat harmony bonus or speculative harmony leaf heuristic.
- Clamp a successful gain before multiplying by success probability: `p * min(gain, headroom)`. The technique shares one success branch; the stability floor and survival mass come from the actual transition's projection, not a second interpreter. Forced-failure checks are separate and can mark a line as requiring probabilistic survival.
- When a live line has a terminal floor and partial survival, where the continuation guard allows it, weight the surviving score against the finished floor score. Condition the continuation's stability and penalty on survival; progress remains expected. Cached child values stay on the survival-conditioned continuation; weighting belongs to the parent. The displayed plan follows the surviving line, not the probability-weighted outcome.

## Workers and results

The inline worker loads via a blob URL. Workers revive plain data, keep local caches and partition root keys by stride. Results merge with survival precedence, score and key tie-breaks. Workers yield and check cancellation between depth passes; the client ignores stale epochs and settles superseded requests. An unavailable or failing worker falls back to synchronous search. Known limitation: partitions deepen independently, so with more than one thread the merge can compare root scores from different depths; the result reports the shallowest common depth. Finished lines do not have this problem and are compared across partitions.

`SearchResult.outcomeProjection` carries tier, bars, binding bar and auto-finish. UI formats it rather than recomputing thresholds. Recommendations use simulated completion/perfection deltas to show triggered gains; stability shows the gain readout, not the survival floor. `expectedFinalState.projectedSuccessChance` describes the planned bars, not the next action's success roll. Older snapshots can lack a projection.
