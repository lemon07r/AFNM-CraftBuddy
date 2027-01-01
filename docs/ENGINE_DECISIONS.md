# Engine decisions

These measurements describe the named workload, not current timing guarantees. [Optimizer design](OPTIMIZER_DESIGN.md) is the current architecture; [Development](DEVELOPMENT.md#validation-matrix) owns reproduction commands.

## Experimental-prior retirement (7.0)

The optional MCTS prior produced identical top recommendations on 16/16 fixed-work replays at 6,000 nodes and was about 48% slower. At equal time it agreed with a deeper search on 18/32 runs, versus 24/32 without it. Removing the prior left every entry of the 32-entry TypeScript digest identical, including all 95,688 expanded nodes. Keep one engine and one transition golden. The golden pins implementation behavior, not universal game parity.

## Work versus depth

- **Cross-step cache, July 2026.** Same-state tutorial replay redispatch went from 523 expanded nodes to nearly zero. After stepping, none of eight same-state entries had a queue-exact match; removing future condition context would be incorrect.
- **Stable early exit, July 2026.** Three stable passes and a clear lead over relevant challengers avoided thousands of expansions in low-stability replays (8,259 → 271, 9,078 → 300, both depth 5). The old depth threshold almost never fired on clock-bound searches. Contested replays still need work.
- **Beam width, 7.0.** Wider endgame beams recovered an individual forge move but cost a full depth on other replays. At 6k fixed nodes the adaptive beam agreed with a deeper search on 12/16 replays, versus 11/16 with a six-wide minimum for the last three turns. Deeper search is a comparison, not an exhaustive oracle.
- **Worker pool, July 2026.** Six replay payloads kept the same top move with one, two or four workers. At two workers, time-bound samples did 1.71–2.43× as much work per millisecond as sync, but low-stability early exits gained nothing. Parallel search gains frontier work; it does not shorten a fixed wall-time limit.

## Playing crafts out (7.7)

`scripts/optimizer/regret.ts` solves small generated crafts exactly and counts how often an engine misses the best guaranteed tier. `--long` compares payouts on crafts too long to solve. `scripts/optimizer/closed-loop.ts` replans recorded crafts turn by turn against seeded conditions and success rolls. All three use CraftBuddy's own transition model, so they measure decisions, not fidelity.

- **Cause.** The search stopped short of the end of the craft and guessed what leftover resources were worth. It recast buffs on Qi it needed later, or ended long crafts with Qi unspent. The early-end veto also overruled better finished lines.
- **Solved crafts**, 1,000 nodes, missed top tier of three rosters: 0, 21 and 29 in 7.6; 0, 4 and 2 in 7.7 (of 85, 90 and 68).
- **Long crafts**, 1,000 nodes, mean payout: 6.37, 6.68 and 5.00 in 7.6; 6.53, 7.04 and 5.43 in 7.7.
- **Recorded crafts.** No clear difference at 1,000 nodes (+0.08 ± 0.07 on a scale where a tier is 2, 13 crafts with 12 seeds each). Earlier builds of the same probe gave +0.02 ± 0.06 at 2,000 nodes. At 80 nodes, about what a slow PC gets on a big roster, +0.21 ± 0.10 and no failed crafts (2 of 168 before). 7.7 at 1,000 nodes also matched 7.6 at 2,000, which is why the presets got shorter.
- **Rejected.** A flat recast penalty (recasts are sometimes right), 60% for the probe (starved big rosters), dropping an unfinished first pass (wasted the budget on slow PCs), and ranking beam lines by payout after survival penalties (−0.42 ± 0.04 on two recorded crafts; those penalties only choose between equivalent lines).

## Candidate throughput

- **7.0.** Candidate building dominated the fixed-work TypeScript profile (93.5%). Reusing action frames, avoiding unchanged-cap clones and narrowing metadata-only mastery payment work improved the 32-entry digest from 1.22 to 1.33 nodes/ms without changing its outputs or work. Repeat scoring was under 1%, so a score memo was not pursued.
- **7.5.0.** Faster evaluation and lower per-transition allocation improved the 34-entry digest from 1.06 to 1.36 nodes/ms at identical 86,174 nodes and outputs. This was a measured 28% throughput increase versus 7.4.0, not a latency guarantee.
- **7.6 queue pruning.** Truncating the unreachable condition tail and its cache-key suffix was score-exact on all 17 replay fixtures used for the depth-3/4 comparison. This covers that change on that corpus, not the other 7.6 mechanics changes or every horizon.

Preserve runtime-grounded benchmark contracts, not incidental runner-up order. Report the inputs, node work, completed depth and whether time bound the comparison. Run wall-clock benchmarks without competing test load.
