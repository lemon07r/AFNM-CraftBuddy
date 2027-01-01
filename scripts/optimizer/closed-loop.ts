/**
 * Closed-loop craft comparison: replan every turn until the craft resolves.
 *
 *   bun run scripts/optimizer/closed-loop.ts --out tmp/new.json
 *   bun run scripts/optimizer/closed-loop.ts --engine <checkout> --out tmp/old.json
 *
 * Options: --fixture <a,b>  --seeds <n>  --nodes <n>  --time-ms <n>
 *          --depth <n>  --beam <n>  --max-turns <n>
 *          --probe-roots <n>  finish-probe contenders (0 disables)
 *          --crit <points>  add crit chance, to reach the excess-crit rules
 *          --qi <factor>    scale starting Qi, to make waste costly
 *
 * `--engine` picks the checkout whose search decides. The referee that applies
 * moves always comes from this checkout. Technique success, conditional
 * Stability recovery, generated conditions and the final bonus rolls are drawn
 * per seed and game turn, so runs with equal seeds stay paired even when one
 * line spends extra free actions.
 *
 * Limits: crits and other chance-based gains resolve at their expected value,
 * the search runs on one thread without the cross-turn cache, and the referee
 * is CraftBuddy's own transition model. This measures decisions, not fidelity
 * to the game.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  applySkill,
  CraftingState,
  deriveOutcomeBands,
  getAvailableSkills,
  getBonusAndChance,
  getConditionEffectsForConfig,
  normalizeForecastConditionQueue,
  willAutoFinish,
} from '../../src/optimizer';
import {
  calculateEffectiveActionCosts,
  getAppliedActionSuccessChance,
  getBuffDiscordantConditions,
} from '../../src/optimizer/skills';
import {
  StabilityProjection,
  type StabilityOutcome,
} from '../../src/optimizer/stability';
import { tierForBands } from '../../src/optimizer/outcome';
import { getGeneratedConditionDistribution } from '../../src/optimizer/search/conditions';
import {
  getReplaySearchInput,
  loadOptimizerReplaySnapshot,
} from '../../src/__tests__/fixtures/replaySnapshots';

type Engine = typeof import('../../src/optimizer');

interface Turn {
  key: string;
  qiPaid: number;
  stabilityPaid: number;
  completion: number;
  perfection: number;
  decisionMs: number;
  depth: number;
  nodes: number;
}

interface CraftResult {
  fixture: string;
  seed: number;
  end:
    | 'autoFinish'
    | 'stabilityOut'
    | 'noLegalAction'
    | 'stalled'
    | 'turnLimit'
    | 'illegalMove';
  /** The craft reached an end the game itself would resolve. */
  resolved: boolean;
  tier: string;
  completionBands: number;
  perfectionBands: number;
  completion: number;
  perfection: number;
  qiPaid: number;
  stabilityPaid: number;
  turns: Turn[];
}

const FIXTURE_DIR = path.join(
  __dirname,
  '../../src/__tests__/fixtures/replay-snapshots',
);

const args = process.argv.slice(2);
function option(name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) {
    console.error(`--${name} needs a value`);
    process.exit(2);
  }
  return value;
}
function numberOption(name: string, fallback: number): number {
  const raw = option(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`--${name} needs a positive number`);
    process.exit(2);
  }
  return value;
}

const CHANNEL = {
  condition: 1,
  completionBonus: 2,
  perfectionBonus: 3,
  /** Success and recovery take two channels per action within a turn. */
  action: 16,
} as const;

/** Independent draw per (seed, turn, channel), so lines stay paired by turn. */
function draw(seed: number, turn: number, channel: number): number {
  let h = (seed * 0x9e3779b1) ^ (turn * 0x85ebca6b) ^ (channel * 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Run one transition and capture the Stability branches behind its mean. */
function withStabilityOutcomes<T>(run: () => T): {
  value: T;
  outcomes: StabilityOutcome[];
} {
  const finish = StabilityProjection.prototype.finish;
  let outcomes: StabilityOutcome[] = [];
  StabilityProjection.prototype.finish = function (maximum, decay, cleanup) {
    outcomes = [];
    return finish.call(this, maximum, decay, cleanup, (outcome) => {
      outcomes.push(outcome);
    });
  };
  try {
    return { value: run(), outcomes };
  } finally {
    StabilityProjection.prototype.finish = finish;
  }
}

function sampleStability(
  state: CraftingState,
  outcomes: StabilityOutcome[],
  roll: number,
): CraftingState {
  if (outcomes.length < 2) return state;
  let picked = outcomes[outcomes.length - 1];
  for (const outcome of outcomes) {
    roll -= outcome.probability;
    if (roll < 0) {
      picked = outcome;
      break;
    }
  }
  const stabilityPenalty = state.initialMaxStability - picked.maxStability;
  return state.copy({
    stability: picked.stability,
    stabilityPenalty,
    nativeVariables: state.nativeVariables
      ? {
          ...state.nativeVariables,
          stability: picked.stability,
          stabilitypenalty: stabilityPenalty,
          maxstability: picked.maxStability,
        }
      : state.nativeVariables,
  });
}

function perturbStart(
  state: CraftingState,
  { crit, qi }: { crit: number; qi: number },
): CraftingState {
  if (crit === 0 && qi === 1) return state;
  const native = state.nativeVariables;
  const nextQi = Math.floor(state.qi * qi);
  return state.copy({
    qi: nextQi,
    critChance: state.critChance + crit,
    nativeVariables: native
      ? {
          ...native,
          critchance: (native.critchance ?? state.critChance) + crit,
        }
      : native,
  });
}

function play(
  engine: Engine,
  fixture: string,
  seed: number,
  budget: {
    depth: number;
    nodes: number;
    timeMs: number;
    beam: number;
    finishProbeRoots?: number;
  },
  maxTurns: number,
  perturb: { crit: number; qi: number },
): CraftResult {
  const input = getReplaySearchInput(loadOptimizerReplaySnapshot(fixture));
  const { config, targetCompletion, targetPerfection } = input;
  const bands = deriveOutcomeBands({
    ...config,
    targetCompletion,
    targetPerfection,
  });
  let state = perturbStart(input.state, perturb);
  let condition = input.currentCondition;
  let queue: string[] = normalizeForecastConditionQueue(
    condition,
    input.forecastConditions,
    state.harmony,
    undefined,
    getBuffDiscordantConditions(state.buffs),
  );
  const turns: Turn[] = [];
  let end: CraftResult['end'] = 'turnLimit';
  let gameTurn = 0;
  let actionInTurn = 0;

  let previousPlan: string[] | undefined;
  for (;;) {
    if (willAutoFinish(state, bands)) {
      end = state.stability <= 0 ? 'stabilityOut' : 'autoFinish';
      break;
    }
    if (turns.length >= maxTurns) break;
    if (getAvailableSkills(state, config, condition).length === 0) {
      end = 'noLegalAction';
      break;
    }
    const started = performance.now();
    const result = engine.findBestSkill(
      new engine.CraftingState(state) as unknown as CraftingState,
      config,
      targetCompletion,
      targetPerfection,
      false,
      budget.depth,
      condition,
      queue,
      {
        ...input.searchConfig,
        previousPlan,
        maxNodes: budget.nodes,
        timeBudgetMs: budget.timeMs,
        beamWidth: budget.beam,
        ...(budget.finishProbeRoots === undefined
          ? {}
          : { finishProbeRoots: budget.finishProbeRoots }),
      } as Parameters<Engine['findBestSkill']>[8],
    );
    const decisionMs = performance.now() - started;
    const key = result.recommendation?.skill.key;
    previousPlan = result.optimalRotation?.slice(1);
    if (!key) {
      end = 'stalled';
      break;
    }
    const skill = config.skills.find((candidate) => candidate.key === key);
    const effects = getConditionEffectsForConfig(config, condition);
    const resolve = (successChance?: number): CraftingState | null =>
      skill
        ? applySkill(
            state,
            skill,
            config,
            effects,
            targetCompletion,
            condition,
            targetPerfection,
            successChance === undefined ? {} : { successChance },
          )
        : null;
    const channel = CHANNEL.action + 2 * actionInTurn;
    let applied = withStabilityOutcomes(() => resolve());
    const chance = applied.value
      ? (getAppliedActionSuccessChance(applied.value) ?? 1)
      : 1;
    if (applied.value && chance < 1) {
      const success = draw(seed, gameTurn, channel) < chance ? 1 : 0;
      applied = withStabilityOutcomes(() => resolve(success));
    }
    if (!applied.value || !skill) {
      end = 'illegalMove';
      break;
    }
    const next = sampleStability(
      applied.value,
      applied.outcomes,
      draw(seed, gameTurn, channel + 1),
    );
    const costs = calculateEffectiveActionCosts(
      state,
      skill,
      config.minStability,
      effects,
      config,
    );
    turns.push({
      key,
      qiPaid: costs.qiCost,
      stabilityPaid: costs.stabilityCost,
      completion: next.completion - state.completion,
      perfection: next.perfection - state.perfection,
      decisionMs,
      depth: result.searchMetrics?.depthReached ?? 0,
      nodes: result.searchMetrics?.nodesExplored ?? 0,
    });
    if (skill.consumesTurn ?? skill.actionKind !== 'item') {
      const upcoming = queue[0];
      const shifted = queue.slice(1);
      let roll = draw(seed, gameTurn, CHANNEL.condition);
      const distribution = getGeneratedConditionDistribution(
        upcoming,
        shifted,
        next.conditionGenerationHarmony ?? next.harmony,
        getBuffDiscordantConditions(next.buffs),
      );
      let appended = distribution[distribution.length - 1].condition;
      for (const entry of distribution) {
        roll -= entry.probability;
        if (roll < 0) {
          appended = entry.condition;
          break;
        }
      }
      condition = upcoming;
      queue = [...shifted, appended];
      gameTurn += 1;
      actionInTurn = 0;
    } else {
      actionInTurn += 1;
    }
    state = next;
  }

  // With Stability left and no legal action, the game never awards anything.
  const resolved = end === 'autoFinish' || end === 'stabilityOut';
  // The game rolls the partial band of each bar once, at the end. Those rolls
  // use a fixed turn so both lines of a pair share them.
  const settled = (value: number, target: number, channel: number): number => {
    if (target <= 0) return 1;
    const band = getBonusAndChance(Math.max(0, value), target);
    return (
      band.guaranteed + (draw(seed, -1, channel) < band.bonusChance ? 1 : 0)
    );
  };
  const completionBands = settled(
    state.completion,
    bands.completionTarget,
    CHANNEL.completionBonus,
  );
  const perfectionBands = settled(
    state.perfection,
    bands.perfectionTarget,
    CHANNEL.perfectionBonus,
  );
  const sum = (pick: (turn: Turn) => number): number =>
    turns.reduce((total, turn) => total + pick(turn), 0);
  return {
    fixture: fixture.replace('.snapshot.json', ''),
    seed,
    end,
    resolved,
    tier: resolved
      ? tierForBands(completionBands, perfectionBands, bands.hasSublimeOutcome)
      : 'unresolved',
    completionBands,
    perfectionBands,
    completion: state.completion,
    perfection: state.perfection,
    qiPaid: sum((turn) => turn.qiPaid),
    stabilityPaid: sum((turn) => turn.stabilityPaid),
    turns,
  };
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  );
}

async function main(): Promise<void> {
  const root = path.resolve(option('engine') ?? path.join(__dirname, '../..'));
  const engine = (await import(
    path.join(root, 'src/optimizer/index.ts')
  )) as Engine;
  const wanted = option('fixture')?.split(',');
  const fixtures = readdirSync(FIXTURE_DIR)
    .filter((file) => file.endsWith('.snapshot.json'))
    .filter(
      (file) => !wanted || wanted.includes(file.replace('.snapshot.json', '')),
    )
    .sort();
  if (fixtures.length === 0) {
    console.error('no matching fixtures');
    process.exit(2);
  }
  const seeds = numberOption('seeds', 4);
  const maxTurns = numberOption('max-turns', 80);
  const budget = {
    depth: numberOption('depth', 48),
    nodes: numberOption('nodes', 1500),
    timeMs: numberOption('time-ms', 600_000),
    beam: numberOption('beam', 5),
    finishProbeRoots:
      option('probe-roots') === undefined
        ? undefined
        : Number(option('probe-roots')),
  };

  const perturb = {
    crit: numberOption('crit', 0),
    qi: numberOption('qi', 1),
  };

  const results: CraftResult[] = [];
  for (const fixture of fixtures) {
    for (let seed = 1; seed <= seeds; seed++) {
      const result = play(engine, fixture, seed, budget, maxTurns, perturb);
      results.push(result);
      const times = result.turns.map((turn) => turn.decisionMs);
      console.log(
        `${result.fixture} s${seed} ${result.end} ${result.tier} ` +
          `bands ${result.completionBands}/${result.perfectionBands} ` +
          `turns ${result.turns.length} qi ${Math.round(result.qiPaid)} ` +
          `stab ${Math.round(result.stabilityPaid)} ` +
          `ms p50 ${Math.round(quantile(times, 0.5))} p95 ${Math.round(quantile(times, 0.95))}`,
      );
    }
  }
  const out = option('out');
  if (out) {
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    writeFileSync(
      out,
      JSON.stringify({ root, budget, perturb, results }, null, 1),
    );
    console.log(`wrote ${out}`);
  }
}

void main();
