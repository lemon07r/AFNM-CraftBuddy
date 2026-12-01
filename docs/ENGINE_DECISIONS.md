# Engine decisions

These measurements describe the named workload, not current timing guarantees. [Optimizer design](OPTIMIZER_DESIGN.md) is the current architecture; [Development](DEVELOPMENT.md#validation-matrix) owns reproduction commands.

## Experimental-prior retirement (7.0)

The optional MCTS prior produced identical top recommendations on 16/16 fixed-work replays at 6,000 nodes and was about 48% slower. At equal time it agreed with a deeper search on 18/32 runs, versus 24/32 without it. Removing the prior left every entry of the 32-entry TypeScript digest identical, including all 95,688 expanded nodes. Keep one engine and one transition golden. The golden pins implementation behavior, not universal game parity.

## Work versus depth

- **Cross-step cache, July 2026.** Same-state tutorial replay redispatch went from 523 expanded nodes to nearly zero. After stepping, none of eight same-state entries had a queue-exact match; removing future condition context would be incorrect.
- **Stable early exit, July 2026.** Three stable passes and a clear lead over relevant challengers avoided thousands of expansions in low-stability replays (8,259 → 271, 9,078 → 300, both depth 5). The old depth threshold almost never fired on clock-bound searches. Contested replays still need work.
- **Beam width, 7.0.** Wider endgame beams recovered an individual forge move but cost a full depth on other replays. At 6k fixed nodes the adaptive beam agreed with a deeper search on 12/16 replays, versus 11/16 with a six-wide minimum for the last three turns. Deeper search is a comparison, not an exhaustive oracle.
- **Worker pool, July 2026.** Six replay payloads kept the same top move with one, two or four workers. At two workers, time-bound samples did 1.71–2.43× as much work per millisecond as sync, but low-stability early exits gained nothing. Parallel search gains frontier work; it does not shorten a fixed wall-time limit.

## Candidate throughput

- **7.0.** Candidate building dominated the fixed-work TypeScript profile (93.5%). Reusing action frames, avoiding unchanged-cap clones and narrowing metadata-only mastery payment work improved the 32-entry digest from 1.22 to 1.33 nodes/ms without changing its outputs or work. Repeat scoring was under 1%, so a score memo was not pursued.
- **7.5.0.** Faster evaluation and lower per-transition allocation improved the 34-entry digest from 1.06 to 1.36 nodes/ms at identical 86,174 nodes and outputs. This was a measured 28% throughput increase versus 7.4.0, not a latency guarantee.
- **7.6 queue pruning.** Truncating the unreachable condition tail and its cache-key suffix was score-exact on all 17 replay fixtures used for the depth-3/4 comparison. This covers that change on that corpus, not the other 7.6 mechanics changes or every horizon.

Preserve runtime-grounded benchmark contracts, not incidental runner-up order. Report the inputs, node work, completed depth and whether time bound the comparison. Run wall-clock benchmarks without competing test load.
