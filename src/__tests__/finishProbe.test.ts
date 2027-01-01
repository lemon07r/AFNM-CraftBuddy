import {
  applySkill,
  CraftingState,
  findBestSkill,
  type OptimizerConfig,
  type SkillDefinition,
} from '../optimizer';
import { promoteBestFinisher } from '../optimizer/search';
import { hasResourceCondition } from '../optimizer/search/resourceConditions';
import type { SkillRecommendation } from '../optimizer/search/types';
import { BuffType } from '../optimizer/state';

const bankedHeat = {
  name: 'Banked Heat',
  canStack: true,
  maxStacks: 6,
  effects: [],
  onFusion: [{ kind: 'addStack', stacks: { value: 1 } }],
  onRefine: [],
  stacks: 1,
};

function skill(
  name: string,
  type: SkillDefinition['type'],
  qiCost: number,
  stabilityCost: number,
  effects: unknown[],
  overrides: Partial<SkillDefinition> = {},
): SkillDefinition {
  return {
    name,
    key: name.toLowerCase().replace(/ /g, '_'),
    type,
    actionKind: 'skill',
    qiCost,
    stabilityCost,
    successChance: 1,
    baseCompletionGain: 0,
    basePerfectionGain: 0,
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1,
    toxicityCost: 0,
    toxicityCleanse: 0,
    cooldown: 0,
    effects,
    ...overrides,
  } as SkillDefinition;
}

/** Stoke and Fuse, Tentative Fusion and Draw the Temper as the game has them. */
function forgeSkills(costFactor: number): SkillDefinition[] {
  const qi = (cost: number): number => Math.floor(cost * costFactor);
  return [
    skill('Stoke and Fuse', 'fusion', qi(50), 15, [
      { kind: 'completion', amount: { value: 2, stat: 'intensity' } },
      { kind: 'createBuff', buff: bankedHeat, stacks: { value: 1 } },
    ]),
    skill('Tentative Fusion', 'fusion', qi(18), 5, [
      { kind: 'completion', amount: { value: 1.8, stat: 'intensity' } },
    ]),
    skill(
      'Draw the Temper',
      'refine',
      qi(18),
      5,
      [{ kind: 'perfection', amount: { value: 2, stat: 'control' } }],
      {
        preventsMaxStabilityDecay: true,
        buffCost: { buffName: 'banked_heat', amount: 1 },
      },
    ),
    skill('Wait', 'support', 0, 10, []),
  ];
}

interface Start {
  qi: number;
  stability: number;
  completion: number;
  perfection: number;
  heat: number;
  costFactor?: number;
}

function playCraft(start: Start, maxNodes: number, depth: number) {
  const config = {
    maxQi: 500,
    maxStability: 100,
    targetCompletion: 1000,
    targetPerfection: 1000,
    maxCompletion: 1000,
    maxPerfection: 1000,
    baseIntensity: 100,
    baseControl: 100,
    minStability: 0,
    skills: forgeSkills(start.costFactor ?? 1),
    defaultBuffMultiplier: 1.4,
    isSublimeCraft: false,
    targetMultiplier: 1,
  } as OptimizerConfig;
  let state = new CraftingState({
    qi: start.qi,
    stability: start.stability,
    initialMaxStability: 100,
    completion: start.completion,
    perfection: start.perfection,
    critChance: 0,
    step: 8,
    buffs: new Map([
      [
        'banked_heat',
        {
          name: 'Banked Heat',
          stacks: start.heat,
          definition: bankedHeat,
        },
      ],
    ]),
  } as never);
  const line: string[] = [];
  while (
    state.stability > 0 &&
    (state.completion < 1000 || state.perfection < 1000) &&
    line.length < 20
  ) {
    const pick = findBestSkill(
      state,
      config,
      1000,
      1000,
      false,
      depth,
      undefined,
      [],
      { maxNodes, timeBudgetMs: 600_000 },
    ).recommendation?.skill;
    const next =
      pick && applySkill(state, pick, config, [], 1000, undefined, 1000);
    if (!next) break;
    line.push(pick.name);
    state = next;
  }
  return { line, completion: state.completion, perfection: state.perfection };
}

describe('finishing a craft on limited Qi and Stability', () => {
  // Stoke gains more now but its Qi and Stability are needed to finish both
  // bars, which only shows one action past a five-turn search.
  const trap: Start = {
    qi: 84,
    stability: 30,
    completion: 420,
    perfection: 600,
    heat: 1,
    costFactor: 0.8,
  };

  it.each([
    ['a shallow search', trap, 5, 6000],
    ['a small budget', trap, 32, 300],
    ['no Qi reduction', { ...trap, qi: 108, costFactor: 1 }, 5, 6000],
    ['less Completion left', { ...trap, completion: 460 }, 5, 6000],
    ['more Heat', { ...trap, heat: 3 }, 5, 6000],
  ])('fills both bars with %s', (_, start, depth, nodes) => {
    expect(playCraft(start, nodes, depth)).toMatchObject({
      completion: 1000,
      perfection: 1000,
    });
  });

  it('skips the recast when a cheap fusion leaves room to finish', () => {
    const result = playCraft(
      { qi: 50, stability: 15, completion: 820, perfection: 800, heat: 5 },
      6000,
      5,
    );
    expect(result).toMatchObject({ completion: 1000, perfection: 1000 });
    expect(result.line).not.toContain('Stoke and Fuse');
  });

  it('still recasts when only the recast secures the last bar', () => {
    expect(
      playCraft(
        { qi: 50, stability: 5, completion: 810, perfection: 1000, heat: 5 },
        6000,
        5,
      ),
    ).toMatchObject({ line: ['Stoke and Fuse'], completion: 1000 });
  });
});

describe('a long craft with plenty of Qi', () => {
  const skills = [
    skill('Refine', 'refine', 5, 5, [], { basePerfectionGain: 60 }),
    skill('Fuse', 'fusion', 5, 5, [], { baseCompletionGain: 60 }),
    skill('Settle', 'stabilize', 30, 0, [], { stabilityGain: 30 }),
    skill('Wait', 'support', 0, 10, []),
  ];
  const config = {
    maxQi: 300,
    maxStability: 60,
    targetCompletion: 100,
    targetPerfection: 100,
    maxCompletion: 399,
    maxPerfection: 1e6,
    minStability: 0,
    baseIntensity: 1,
    baseControl: 1,
    skills,
    isSublimeCraft: true,
    targetMultiplier: 2,
    defaultBuffMultiplier: 1.4,
  } as OptimizerConfig;

  it('turns its Qi into bands instead of ending with most of it unspent', () => {
    let state = new CraftingState({
      qi: 300,
      stability: 60,
      initialMaxStability: 60,
      completion: 0,
      perfection: 0,
      critChance: 0,
    });
    let previousPlan: string[] | undefined;
    for (let turn = 0; turn < 80 && state.stability > 0; turn++) {
      const result = findBestSkill(
        state,
        config,
        100,
        100,
        false,
        32,
        undefined,
        [],
        { maxNodes: 1000, timeBudgetMs: 600_000, previousPlan },
      );
      if (!result.recommendation) break;
      previousPlan = result.optimalRotation?.slice(1);
      state = applySkill(state, result.recommendation.skill, config, [], 100)!;
    }
    expect(state.completion).toBeGreaterThanOrEqual(230);
    expect(state.perfection).toBeGreaterThan(1500);
    expect(state.qi).toBeLessThan(100);
  });
});

describe('what a finished line may claim', () => {
  const config = (skills: SkillDefinition[]): OptimizerConfig =>
    ({
      maxQi: 100,
      maxStability: 60,
      targetCompletion: 100,
      targetPerfection: 100,
      maxCompletion: 399,
      maxPerfection: 399,
      minStability: 0,
      baseIntensity: 1,
      baseControl: 1,
      skills,
      isSublimeCraft: true,
      targetMultiplier: 2,
      defaultBuffMultiplier: 1.4,
    }) as OptimizerConfig;
  const start = (stability: number): CraftingState =>
    new CraftingState({
      qi: 100,
      stability,
      initialMaxStability: 60,
      completion: 0,
      perfection: 0,
      critChance: 0,
    });
  const lead = (skills: SkillDefinition[], rootSkillKeys?: string[]) =>
    findBestSkill(
      start(10),
      config(skills),
      100,
      100,
      false,
      8,
      undefined,
      [],
      {
        maxNodes: 2000,
        timeBudgetMs: 600_000,
        ...(rootSkillKeys ? { rootSkillKeys } : {}),
      },
    ).recommendation!;
  const sure = skill('Sure Hit', 'fusion', 5, 10, [], {
    baseCompletionGain: 100,
    basePerfectionGain: 100,
  });
  const gamble = skill('Gamble', 'fusion', 5, 10, [], {
    baseCompletionGain: 398,
    basePerfectionGain: 398,
    successChance: 0.5,
  });

  it('does not trade a certain result for a coin flip', () => {
    expect(lead([sure, gamble]).skill.name).toBe('Sure Hit');
  });

  it('scores the finish of a worker that holds a single move', () => {
    expect(lead([sure, gamble], ['sure_hit']).finishScore).toBeDefined();
  });
});

describe('hasResourceCondition', () => {
  it('spots thresholds in conditions and expressions', () => {
    const eqn = (value: string) => ({
      stats: { control: { value: 1, eqn: value } },
    });
    expect(hasResourceCondition([eqn('pool > maxpool * 0.75')])).toBe(true);
    expect(
      hasResourceCondition({
        condition: { kind: 'stability', percentage: 50, mode: 'less' },
      }),
    ).toBe(true);
    expect(hasResourceCondition(eqn('maxpool * 0.1'))).toBe(false);
    expect(hasResourceCondition({ kind: 'pool', amount: { value: 5 } })).toBe(
      false,
    );
  });
});

describe('promoteBestFinisher', () => {
  const entry = (
    key: string,
    finishScore: number,
    finishExact: boolean,
    yieldsToSafeAlternative = false,
  ): SkillRecommendation =>
    ({
      skill: { key },
      finishScore,
      finishExact,
      yieldsToSafeAlternative,
    }) as SkillRecommendation;
  const leader = (ranked: SkillRecommendation[]): string => {
    promoteBestFinisher(ranked, 1);
    return ranked[0].skill.key;
  };

  it('keeps a safe leader while any safe line is only partly explored', () => {
    expect(
      leader([
        entry('safe', 10, true),
        entry('other', 9, false),
        entry('risky', 500, true, true),
      ]),
    ).toBe('safe');
  });

  it('leads with a risky move once every safe line is known to be worse', () => {
    expect(
      leader([entry('safe', 10, true), entry('risky', 500, true, true)]),
    ).toBe('risky');
  });

  it('keeps the search order when the finished lines are nearly equal', () => {
    expect(leader([entry('a', 10, true), entry('b', 15, true)])).toBe('a');
    expect(leader([entry('a', 10, true), entry('b', 25, true)])).toBe('b');
  });

  it('ignores moves the probe never finished', () => {
    expect(leader([{ ...entry('a', 0, false), finishScore: undefined }])).toBe(
      'a',
    );
  });
});
