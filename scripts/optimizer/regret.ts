/**
 * Decision regret on small crafts that can be solved exactly.
 *
 *   bun run scripts/optimizer/regret.ts [--engine <checkout>] [--cases <n>]
 *     [--nodes <n>] [--depth <n>] [--seed <n>] [--roster <a,b>] [--verbose]
 *
 * Every case is deterministic, so exhaustive play gives the best result
 * the game can award from that start. The engine then replans each turn and is
 * scored on what it gives up. The optimum shares CraftBuddy's transition model
 * but none of its search, scoring or ranking.
 */
import path from 'node:path';

import {
  applySkill,
  BuffType,
  CraftingState,
  deriveOutcomeBands,
  getAvailableSkills,
  bandThreshold,
  getBonusAndChance,
  willAutoFinish,
  type OptimizerConfig,
  type SkillDefinition,
} from '../../src/optimizer';

type Engine = typeof import('../../src/optimizer');
type Effect = NonNullable<SkillDefinition['effects']>[number];
type Buff = NonNullable<SkillDefinition['grantedBuff']>;

const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const index = args.indexOf(`--${name}`);
  return index < 0 ? fallback : (args[index + 1] ?? fallback);
};

const amount = (value: number, stat?: string) => ({ value, stat }) as never;
const gain = (kind: string, value: number, stat?: string): Effect =>
  ({ kind, amount: amount(value, stat) }) as Effect;
const grant = (buff: Buff, stacks = 1): Effect =>
  ({ kind: 'createBuff', buff, stacks: { value: stacks } }) as Effect;

function skill(
  name: string,
  type: SkillDefinition['type'],
  qiCost: number,
  stabilityCost: number,
  effects: Effect[],
  extra: Partial<SkillDefinition> = {},
): SkillDefinition {
  const amountOf = (kind: string): number =>
    effects.reduce(
      (sum, effect) =>
        effect.kind === kind
          ? sum + (effect as { amount: { value: number } }).amount.value
          : sum,
      0,
    );
  const granted = effects.find((effect) => effect.kind === 'createBuff') as
    | { buff: Buff }
    | undefined;
  return {
    name,
    key: name.toLowerCase().replace(/ /g, '_'),
    type,
    actionKind: 'skill',
    qiCost,
    stabilityCost,
    successChance: 1,
    baseCompletionGain: amountOf('completion'),
    basePerfectionGain: amountOf('perfection'),
    stabilityGain: amountOf('stability'),
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1,
    scalesWithIntensity: amountOf('completion') > 0,
    scalesWithControl: amountOf('perfection') > 0,
    preventsMaxStabilityDecay: false,
    toxicityCost: 0,
    toxicityCleanse: 0,
    cooldown: 0,
    effects,
    ...(granted ? { grantedBuff: granted.buff } : {}),
    ...extra,
  } as SkillDefinition;
}

const bankedHeat = {
  name: 'Banked Heat',
  canStack: true,
  maxStacks: 6,
  effects: [],
  onFusion: [{ kind: 'addStack', stacks: { value: 1 } }],
  onRefine: [],
  stacks: 1,
} as unknown as Buff;
const timedBuff = (name: string, stat: string, value: number): Buff =>
  ({
    name,
    canStack: true,
    maxStacks: 3,
    stats: { [stat]: { value, stat } },
    effects: [{ kind: 'addStack', stacks: { value: -1 } }],
    onFusion: [],
    onRefine: [],
    stacks: 1,
  }) as unknown as Buff;

const noDecay = { preventsMaxStabilityDecay: true };
const heat = (count: number) => ({
  ...noDecay,
  buffCost: { buffName: 'banked_heat', amount: count },
});
const wait = skill('Wait', 'support', 0, 10, []);
const stoke = skill('Stoke and Fuse', 'fusion', 50, 15, [
  gain('completion', 2, 'intensity'),
  grant(bankedHeat),
]);
const tentative = skill('Tentative Fusion', 'fusion', 18, 5, [
  gain('completion', 1.8, 'intensity'),
]);
const draw = skill(
  'Draw the Temper',
  'refine',
  18,
  5,
  [gain('perfection', 2, 'control')],
  heat(1),
);

/** Costs and effects follow the 0.7.26 definitions where a skill exists. */
const ROSTERS: Record<string, SkillDefinition[]> = {
  heat: [stoke, tentative, draw, wait],
  furnace: [
    stoke,
    skill('Simple Fusion', 'fusion', 0, 10, [
      gain('completion', 1, 'intensity'),
    ]),
    draw,
    skill(
      'Quench the Furnace',
      'stabilize',
      0,
      0,
      [gain('stability', 30)],
      heat(3),
    ),
    skill('Bank the Furnace', 'support', 0, 5, [gain('pool', 25)], heat(2)),
    wait,
  ],
  buffs: [
    skill('Fuse', 'fusion', 10, 10, [gain('completion', 1, 'intensity')]),
    skill('Refine', 'refine', 18, 10, [gain('perfection', 1, 'control')]),
    skill('Kindle', 'support', 25, 5, [
      grant(timedBuff('Kindled', 'intensity', 0.6), 3),
    ]),
    skill('Sharpen', 'support', 25, 5, [
      grant(timedBuff('Sharpened', 'control', 0.6), 3),
    ]),
    skill('Steady', 'stabilize', 40, 0, [gain('stability', 20)], {
      ...noDecay,
      cooldown: 3,
    }),
    wait,
  ],
};

interface Case {
  config: OptimizerConfig;
  state: CraftingState;
}

function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCase(skills: SkillDefinition[], random: () => number): Case {
  const between = (low: number, high: number, step: number): number =>
    low + step * Math.floor(random() * ((high - low) / step + 1));
  const heatStacks = skills.includes(stoke) ? between(0, 5, 1) : 0;
  const stats = {
    baseIntensity: between(80, 130, 5),
    baseControl: between(80, 130, 5),
  };
  return {
    config: {
      maxQi: 500,
      maxStability: 100,
      targetCompletion: 1000,
      targetPerfection: 1000,
      maxCompletion: 1000,
      maxPerfection: 1000,
      ...stats,
      minStability: 0,
      skills,
      defaultBuffMultiplier: 1.4,
      isSublimeCraft: false,
      targetMultiplier: 1,
    } as OptimizerConfig,
    state: new CraftingState({
      qi: between(30, 160, 2),
      stability: between(15, 40, 5),
      initialMaxStability: 100,
      completion: between(300, 800, 20),
      perfection: between(300, 800, 20),
      critChance: 0,
      critMultiplier: 150,
      qiCostReduction: between(0, 20, 10),
      step: 8,
      buffs: heatStacks
        ? new Map([
            [
              'banked_heat',
              {
                name: 'Banked Heat',
                stacks: heatStacks,
                definition: bankedHeat,
              },
            ],
          ])
        : new Map(),
    } as never),
  };
}

/**
 * Sublime crafts with resources for 15 to 60 turns and caps far above the tier.
 * Too long to solve, so engines are compared on what the crafts pay out.
 */
function makeLongCase(skills: SkillDefinition[], random: () => number): Case {
  const between = (low: number, high: number, step: number): number =>
    low + step * Math.floor(random() * ((high - low) / step + 1));
  const { config, state } = makeCase(skills, random);
  const stability = between(40, 100, 10);
  return {
    config: {
      ...config,
      isSublimeCraft: true,
      targetMultiplier: 2,
      maxStability: stability,
      maxCompletion: bandThreshold(1000, between(2, 6, 1)),
      maxPerfection: bandThreshold(1000, between(3, 12, 1)),
    },
    state: new CraftingState({
      ...state,
      qi: between(150, 500, 10),
      stability,
      initialMaxStability: stability,
      completion: between(0, 800, 40),
      perfection: between(0, 800, 40),
    } as never),
  };
}

/** Tier first, then the bands the game pays for beyond it. */
function longCraftValue(state: CraftingState): number {
  const bands = (value: number): number => {
    const { guaranteed, bonusChance } = getBonusAndChance(value, 1000);
    return guaranteed + bonusChance;
  };
  const completion = bands(state.completion);
  const perfection = bands(state.perfection);
  if (completion < 1) return completion;
  const sublime = Math.min(completion, perfection, 2) / 2;
  return 2 + 4 * sublime + perfection + 0.25 * Math.min(completion, 5);
}

const TIER = 10;
/** Longer than any line these rosters can sustain; checked on every case. */
const SOLVER_TURNS = 40;

/**
 * Guaranteed tier first (fail 0, basic 1, perfect 2), expected tier second:
 * a plan that secures its result beats a gamble, and equal guarantees are
 * separated by what the closing bonus rolls add on average.
 */
function craftValue(state: CraftingState): number {
  const chance = (value: number): number => {
    const { guaranteed, bonusChance } = getBonusAndChance(value, 1000);
    return guaranteed >= 1 ? 1 : bonusChance;
  };
  const completion = chance(state.completion);
  const perfection = chance(state.perfection);
  const guaranteed = completion < 1 ? 0 : perfection < 1 ? 1 : 2;
  return TIER * guaranteed + completion * (1 + perfection);
}

const step = (
  { config }: Case,
  state: CraftingState,
  move: SkillDefinition,
): CraftingState | null =>
  applySkill(state, move, config, [], 1000, undefined, 1000);

function solve(c: Case): number {
  const bands = deriveOutcomeBands(c.config);
  const memo = new Map<string, number>();
  const visit = (state: CraftingState, turnsLeft: number): number => {
    if (willAutoFinish(state, bands) || turnsLeft === 0)
      return craftValue(state);
    const key = `${turnsLeft}|${state.completion}|${state.perfection}|${state.getCacheKey()}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let best = 0;
    const moves = getAvailableSkills(state, c.config);
    if (moves.length === 0) best = craftValue(state);
    for (const move of moves) {
      const next = step(c, state, move);
      if (next) best = Math.max(best, visit(next, turnsLeft - 1));
      if (best >= 2 * TIER + 2) break;
    }
    memo.set(key, best);
    return best;
  };
  return visit(c.state, SOLVER_TURNS);
}

async function main(): Promise<void> {
  const root = path.resolve(option('engine', path.join(__dirname, '../..')));
  const engine = (await import(
    path.join(root, 'src/optimizer/index.ts')
  )) as Engine;
  const count = Number(option('cases', '100'));
  const nodes = Number(option('nodes', '300'));
  const depth = Number(option('depth', '48'));
  const long = args.includes('--long');
  const rosters = option('roster', Object.keys(ROSTERS).join(',')).split(',');
  for (const roster of rosters) {
    const random = makeRandom(Number(option('seed', '1')));
    let regret = 0;
    let optimal = 0;
    let missedTier = 0;
    let securable = 0;
    let ms = 0;
    let turns = 0;
    let solved = 0;
    const values: number[] = [];
    let qiLeft = 0;
    const slowest: number[] = [];
    while (solved < count) {
      const c = (long ? makeLongCase : makeCase)(ROSTERS[roster], random);
      const best = long ? Infinity : solve(c);
      if (best < 0.5) continue; // Nothing here is worth deciding.
      solved++;
      const bands = deriveOutcomeBands(c.config);
      const line: string[] = [];
      let previousPlan: string[] | undefined;
      let state = c.state;
      while (!willAutoFinish(state, bands) && line.length < (long ? 120 : 30)) {
        const started = performance.now();
        const result = engine.findBestSkill(
          new engine.CraftingState(state) as unknown as CraftingState,
          c.config,
          1000,
          1000,
          false,
          depth,
          undefined,
          [],
          {
            maxNodes: nodes,
            timeBudgetMs: 600_000,
            beamWidth: 5,
            previousPlan,
          } as never,
        );
        const key = result.recommendation?.skill.key;
        previousPlan = result.optimalRotation?.slice(1);
        ms += performance.now() - started;
        slowest.push(performance.now() - started);
        const move = c.config.skills.find((candidate) => candidate.key === key);
        const next = move && step(c, state, move);
        if (!next) break;
        line.push(move.name);
        state = next;
      }
      turns += line.length;
      if (long) {
        values.push(longCraftValue(state));
        qiLeft += state.qi / c.state.qi;
        if (args.includes('--verbose'))
          console.log(
            `${roster} ${values[values.length - 1].toFixed(2)} qi ${c.state.qi}->${state.qi}: ${line.join(' > ')}`,
          );
        continue;
      }
      const lost = best - craftValue(state);
      if (lost < -1e-6)
        throw new Error('the engine beat the solver: raise SOLVER_TURNS');
      if (lost < 1e-9) optimal++;
      if (best >= TIER) securable++;
      if (lost > TIER / 2) missedTier++;
      else regret += lost;
      if (args.includes('--verbose') && lost > 0.02)
        console.log(
          `${roster} best ${best.toFixed(2)} lost ${lost.toFixed(2)} from ` +
            `${c.state.completion}/${c.state.perfection} qi ${c.state.qi} ` +
            `stab ${c.state.stability} heat ${c.state.getBuffStacks('banked_heat')}: ${line.join(' > ')}`,
        );
    }
    if (long) {
      const mean = values.reduce((sum, value) => sum + value, 0) / count;
      slowest.sort((a, b) => a - b);
      console.log(
        `${roster.padEnd(8)} value ${mean.toFixed(3)} turns ${(turns / count).toFixed(1)} ` +
          `qi-left ${((100 * qiLeft) / count).toFixed(0)}% ` +
          `ms p50 ${slowest[slowest.length >> 1].toFixed(1)} p95 ${slowest[Math.floor(slowest.length * 0.95)].toFixed(1)}`,
      );
      if (args.includes('--json')) console.log(JSON.stringify(values));
      continue;
    }
    console.log(
      `${roster.padEnd(8)} missed-tier ${missedTier}/${securable} ` +
        `optimal ${optimal}/${count} other-regret ${(regret / count).toFixed(4)} ` +
        `ms/decision ${(ms / Math.max(1, turns)).toFixed(1)}`,
    );
  }
}

void main();
