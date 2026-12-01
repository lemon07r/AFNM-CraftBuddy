import { CraftingState } from '../optimizer';
import type { BuffDefinition } from '../optimizer/gameTypes';
import { hasFatalTechniqueFailure } from '../optimizer/search/safety';
import { applySkill, calculateSkillGains } from '../optimizer/skills';
import { retargetConfig, retargetSkill } from './fixtures/runtime0717';

const convergingJadeCauldron: BuffDefinition = {
  name: 'Converging Jade Cauldron',
  canStack: false,
  effects: [],
  triggeredEffects: [
    {
      trigger: 'perfectionGained',
      effects: [
        {
          kind: 'completion',
          amount: { value: 30, eqn: 'amount / 100' },
        },
      ],
    },
  ],
  onFusion: [{ kind: 'negate' }],
};

const qitherFlood: BuffDefinition = {
  name: 'Qither Flood',
  canStack: true,
  effects: [
    { kind: 'addStack', stacks: { value: 1 } },
    {
      kind: 'maxStability',
      amount: { value: -1 },
      condition: { kind: 'buff', buff: 'self', mode: 'equal', count: 7 },
    },
    {
      kind: 'addStack',
      stacks: { value: -1, scaling: 'stacks', additiveEqn: '1' },
      condition: { kind: 'buff', buff: 'self', mode: 'equal', count: 7 },
    },
  ],
};

const nineFatesFlameIV: BuffDefinition = {
  name: 'Nine Fates Flame (IV)',
  canStack: false,
  stats: {
    critchance: { value: 1, eqn: 'max(0, successChanceBonus * 100 - 100)' },
  },
  effects: [],
};

const fatesFavor: BuffDefinition = {
  name: "Fate's Favor",
  canStack: true,
  stats: {
    successChanceBonus: { value: 0.05, scaling: 'stacks' },
  },
  effects: [],
};

const singularityDantian: BuffDefinition = {
  name: 'Singularity Dantian',
  canStack: false,
  stats: {
    completionBoost: {
      value: 1,
      eqn: 'maxpool > 0 ? max(0, pool / maxpool) * 30 : 0',
    },
    perfectionBoost: {
      value: 1,
      eqn: 'maxpool > 0 ? max(0, pool / maxpool) * 30 : 0',
    },
  },
  effects: [],
};

const maxPoolBuff: BuffDefinition = {
  name: 'Cauldron Reservoir',
  canStack: false,
  stats: {
    maxpool: { value: 100 },
  },
  effects: [],
};

describe('AFNM 0.7.23 mechanics and stat-fold dependencies', () => {
  it('models Converging Jade Cauldron perfection-to-completion trigger and fusion negation', () => {
    const refine = retargetSkill({
      type: 'refine',
      effects: [{ kind: 'perfection', amount: { value: 1, stat: 'control' } }],
    });
    const fusion = retargetSkill({
      name: 'Basic Fusion',
      key: 'basic_fusion',
      type: 'fusion',
      effects: [
        { kind: 'completion', amount: { value: 1, stat: 'intensity' } },
      ],
    });
    const baseState = new CraftingState({
      qi: 100,
      stability: 50,
      buffs: new Map([
        [
          'converging_jade_cauldron',
          {
            name: 'Converging Jade Cauldron',
            stacks: 1,
            definition: convergingJadeCauldron,
          },
        ],
      ]),
    });

    const afterRefine = applySkill(
      baseState,
      refine,
      retargetConfig(refine, { baseControl: 100, baseIntensity: 100 }),
      [],
      500,
      'neutral',
      500,
    );
    expect(afterRefine).not.toBeNull();
    expect(afterRefine!.perfection).toBe(100);
    expect(afterRefine!.completion).toBe(30);
    expect(afterRefine!.getBuffStacks('converging_jade_cauldron')).toBe(1);

    const afterFusion = applySkill(
      afterRefine!,
      fusion,
      retargetConfig(fusion, { baseControl: 100, baseIntensity: 100 }),
      [],
      500,
      'neutral',
      500,
    );
    expect(afterFusion).not.toBeNull();
    expect(afterFusion!.getBuffStacks('converging_jade_cauldron')).toBe(0);
  });

  it('ticks Qither Flood stacks, triggers maxStability -1 at 7, and resets to 1 via additiveEqn', () => {
    const refine = retargetSkill({ type: 'refine' });
    const config = retargetConfig(refine);
    const stateAt6 = new CraftingState({
      qi: 100,
      stability: 50,
      initialMaxStability: 50,
      buffs: new Map([
        [
          'qither_flood',
          {
            name: 'Qither Flood',
            stacks: 6,
            definition: qitherFlood,
          },
        ],
      ]),
    });

    const after7 = applySkill(
      stateAt6,
      refine,
      config,
      [],
      500,
      'neutral',
      500,
    );
    expect(after7).not.toBeNull();
    // Normal turn decay (-1) + Qither Flood (-1) = stabilityPenalty 2
    expect(after7!.stabilityPenalty).toBe(2);
    expect(after7!.getBuffStacks('qither_flood')).toBe(1);
  });

  it('folds positive-stack successChanceBonus before Nine Fates Flame (IV) critchance eqn', () => {
    const refine = retargetSkill({
      type: 'refine',
      effects: [{ kind: 'perfection', amount: { value: 1, stat: 'control' } }],
    });
    const config = retargetConfig(refine, {
      baseControl: 100,
      baseIntensity: 100,
    });
    // Base 0.90 + Fate's Favor (6 stacks * 0.05 = 0.30) = 1.20 -> +20% critchance
    const state = new CraftingState({
      qi: 100,
      stability: 50,
      critChance: 0,
      critMultiplier: 200,
      successChanceBonus: 0.9,
      buffs: new Map([
        [
          'nine_fates_flame_(iv)',
          {
            name: 'Nine Fates Flame (IV)',
            stacks: 1,
            definition: nineFatesFlameIV,
          },
        ],
        [
          "fate's_favor",
          {
            name: "Fate's Favor",
            stacks: 6,
            definition: fatesFavor,
          },
        ],
      ]),
    });

    const gains = calculateSkillGains(state, refine, config, []);
    // 100 * (0.8 + 0.2 * 2.0) = 120
    expect(gains.perfection).toBe(120);
  });

  it('folds buff maxpool before Singularity Dantian completionBoost/perfectionBoost', () => {
    const refine = retargetSkill({
      type: 'refine',
      effects: [{ kind: 'perfection', amount: { value: 1, stat: 'control' } }],
    });
    const config = retargetConfig(refine, {
      maxQi: 100,
      baseControl: 100,
      baseIntensity: 100,
    });
    // Base maxQi=100 + Cauldron Reservoir (+100) = 200; qi=100 -> pool/maxpool = 0.5 -> +15% perfectionBoost
    const state = new CraftingState({
      qi: 100,
      stability: 50,
      buffs: new Map([
        [
          'singularity_dantian',
          {
            name: 'Singularity Dantian',
            stacks: 1,
            definition: singularityDantian,
          },
        ],
        [
          'cauldron_reservoir',
          {
            name: 'Cauldron Reservoir',
            stacks: 1,
            definition: maxPoolBuff,
          },
        ],
      ]),
    });

    const gains = calculateSkillGains(state, refine, config, []);
    expect(gains.perfection).toBe(Math.floor(100 * (1 + 15 / 100)));
  });

  it('tracks exact actionSuccessChance on displayState for hasFatalTechniqueFailure', () => {
    const riskySkill = retargetSkill({
      name: 'Risky Fusion',
      key: 'risky_fusion',
      type: 'fusion',
      stabilityCost: 10,
      successChance: 0.7,
      effects: [
        { kind: 'completion', amount: { value: 1, stat: 'intensity' } },
        { kind: 'stability', amount: { value: 20 } },
      ],
    });
    const safeSkill = retargetSkill({
      name: 'Safe Fusion',
      key: 'safe_fusion',
      type: 'fusion',
      stabilityCost: 10,
      successChance: 1,
      effects: [
        { kind: 'completion', amount: { value: 1, stat: 'intensity' } },
        { kind: 'stability', amount: { value: 20 } },
      ],
    });
    const lowStabState = new CraftingState({
      qi: 100,
      stability: 5,
      initialMaxStability: 50,
    });

    const riskyConfig = retargetConfig(riskySkill, { baseIntensity: 100 });
    const riskyDisplay = applySkill(
      lowStabState,
      riskySkill,
      riskyConfig,
      [],
      500,
      'neutral',
      500,
    )!;
    expect(
      hasFatalTechniqueFailure(
        lowStabState,
        riskySkill,
        riskyConfig,
        [],
        'neutral',
        500,
        500,
        riskyDisplay,
      ),
    ).toBe(true);

    const safeConfig = retargetConfig(safeSkill, { baseIntensity: 100 });
    const safeDisplay = applySkill(
      lowStabState,
      safeSkill,
      safeConfig,
      [],
      500,
      'neutral',
      500,
    )!;
    expect(
      hasFatalTechniqueFailure(
        lowStabState,
        safeSkill,
        safeConfig,
        [],
        'neutral',
        500,
        500,
        safeDisplay,
      ),
    ).toBe(false);
  });

  it('lets a later buff read completion granted by an earlier buff in the same pass', () => {
    // changeCompletion mutates progress before the next buff builds its frame,
    // even when no buff listens for completion gains.
    const grant: BuffDefinition = {
      name: 'Grant',
      canStack: false,
      effects: [{ kind: 'completion', amount: { value: 50 } }],
    };
    const mirror: BuffDefinition = {
      name: 'Mirror',
      canStack: false,
      effects: [
        { kind: 'perfection', amount: { value: 1, eqn: 'completion' } },
      ],
    };
    const idle = retargetSkill({ qiCost: 0, effects: [] });
    const start = new CraftingState({
      qi: 100,
      stability: 50,
      initialMaxStability: 50,
      buffs: new Map([
        ['grant', { name: 'Grant', stacks: 1, definition: grant }],
        ['mirror', { name: 'Mirror', stacks: 1, definition: mirror }],
      ]),
    });

    const next = applySkill(
      start,
      idle,
      retargetConfig(idle),
      [],
      500,
      'neutral',
      500,
    )!;
    expect(next.completion).toBeGreaterThan(0);
    expect(next.perfection).toBe(next.completion);
  });

  it('reads buff-condition counts from the frame built when the buff starts executing', () => {
    // Runtime doExecuteBuff builds `variables` after the technique resolved,
    // and `kind: 'buff'` reads `variables[buff.name]`: the technique's Spark is
    // visible, but Charge created by an earlier effect of the same buff is not
    // until the next action.
    const charger: BuffDefinition = {
      name: 'Charger',
      canStack: false,
      effects: [
        {
          kind: 'createBuff',
          buff: { name: 'Charge', canStack: true, effects: [] },
          stacks: { value: 1 },
        },
        {
          kind: 'perfection',
          amount: { value: 50 },
          condition: {
            kind: 'buff',
            buff: { name: 'Charge' },
            mode: 'more',
            count: 1,
          },
        },
        {
          kind: 'perfection',
          amount: { value: 7 },
          condition: {
            kind: 'buff',
            buff: { name: 'Spark' },
            mode: 'more',
            count: 1,
          },
        },
      ],
    };
    const spark = retargetSkill({
      qiCost: 0,
      effects: [
        {
          kind: 'createBuff',
          buff: { name: 'Spark', canStack: true, effects: [] },
          stacks: { value: 1 },
        },
      ],
    });
    const config = retargetConfig(spark);
    const start = new CraftingState({
      qi: 100,
      stability: 50,
      initialMaxStability: 50,
      buffs: new Map([
        ['charger', { name: 'Charger', stacks: 1, definition: charger }],
      ]),
    });

    const first = applySkill(start, spark, config, [], 500, 'neutral', 500)!;
    expect(first.getBuffStacks('charge')).toBe(1);
    expect(first.perfection).toBe(7);

    const second = applySkill(first, spark, config, [], 500, 'neutral', 500)!;
    expect(second.perfection).toBe(7 + 57);
  });
});
