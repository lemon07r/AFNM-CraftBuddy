import {
  CraftingState,
  explainPlayRules,
  findBestSkill,
  getAvailableSkills,
  type OptimizerConfig,
  type SkillDefinition,
} from '../optimizer';
import { BuffType } from '../optimizer/state';
import {
  applyPlayRules,
  buildPlayRuleCatalog,
  normalizeSkillRules,
  playRulesSignature,
  type KeptBuff,
  type SkillRule,
} from '../settings/playRules';

function skill(
  name: string,
  overrides: Partial<SkillDefinition>,
): SkillDefinition {
  return {
    name,
    key: name.toLowerCase().replace(/ /g, '_'),
    type: 'support',
    actionKind: 'skill',
    qiCost: 0,
    stabilityCost: 0,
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
    ...overrides,
  } as SkillDefinition;
}

const focus = {
  name: 'Inner Focus',
  canStack: true,
  maxStacks: 3,
  stats: { control: { value: 0.1, stat: 'control' } },
  effects: [{ kind: 'addStack', stacks: { value: -1 } }],
  onFusion: [],
  onRefine: [],
  stacks: 1,
};
const gain = (kind: string, value: number, stat: string) =>
  ({ kind, amount: { value, stat } }) as never;

const fuse = skill('Fuse', {
  type: 'fusion',
  stabilityCost: 10,
  baseCompletionGain: 1,
  scalesWithIntensity: true,
  effects: [gain('completion', 1, 'intensity')],
});
const center = skill('Center', {
  qiCost: 10,
  stabilityCost: 5,
  effects: [{ kind: 'createBuff', buff: focus, stacks: { value: 2 } } as never],
  grantedBuff: focus as never,
});
const wait = skill('Wait', { stabilityCost: 10, effects: [] });

const baseConfig = {
  maxQi: 100,
  maxStability: 60,
  baseIntensity: 100,
  baseControl: 100,
  targetCompletion: 1000,
  targetPerfection: 0,
  maxCompletion: 1000,
  maxPerfection: 0,
  minStability: 0,
  skills: [fuse, center, wait],
  defaultBuffMultiplier: 1.4,
} as OptimizerConfig;

const start = (focusStacks = 0): CraftingState =>
  new CraftingState({
    qi: 100,
    stability: 60,
    initialMaxStability: 60,
    critChance: 0,
    buffs: focusStacks
      ? new Map([
          [
            'inner_focus',
            {
              name: 'Inner Focus',
              stacks: focusStacks,
              definition: focus as never,
            },
          ],
        ])
      : new Map(),
  });

const withRules = (skillRules: SkillRule[], keptBuffs: KeptBuff[] = []) =>
  applyPlayRules(baseConfig, { skillRules, keptBuffs });
const never = (target: SkillDefinition): SkillRule => ({
  key: target.key,
  label: target.name,
  rule: 'never',
});
const search = (state: CraftingState, config: OptimizerConfig) =>
  findBestSkill(state, config, 1000, 0, false, 6, undefined, [], {
    maxNodes: 1500,
    timeBudgetMs: 60_000,
  });
const keys = (state: CraftingState, config: OptimizerConfig): string[] =>
  getAvailableSkills(state, config).map(({ key }) => key);

describe('skill limits', () => {
  it('leaves the config untouched when no rule is set', () => {
    expect(withRules([])).toBe(baseConfig);
  });

  it('keeps an excluded skill out of the recommendation and the plan', () => {
    expect(search(start(), baseConfig).recommendation?.skill.key).toBe('fuse');
    const result = search(start(), withRules([never(fuse)]));
    expect(result.recommendation?.skill.key).not.toBe('fuse');
    expect(result.optimalRotation).not.toContain('Fuse');
  });

  it('allows an opener again only once its buff has run out', () => {
    const config = withRules([
      { key: 'center', label: 'Center', rule: 'opener' },
    ]);
    expect(keys(start(), config)).toContain('center');
    expect(keys(start(2), config)).not.toContain('center');
    expect(keys(start(2), baseConfig)).toContain('center');
  });

  it('names the excluded skill when only idle moves remain', () => {
    const config = withRules([never(fuse), never(center)]);
    const state = start();
    const result = search(state, config);
    expect(explainPlayRules(state, config, undefined, result)).toEqual([
      { kind: 'blocked', labels: ['Fuse', 'Center'] },
    ]);
  });

  it('does not stop for a Wait that earns something through a buff', () => {
    const peak = {
      name: 'Third Peak',
      canStack: false,
      effects: [],
      onSupport: [{ kind: 'perfection', amount: { value: 20 } }],
      stacks: 1,
    };
    const config = applyPlayRules(
      { ...baseConfig, maxPerfection: 1000, skills: [fuse, wait] },
      { skillRules: [never(fuse)], keptBuffs: [] },
    );
    const state = start().copy({
      buffs: new Map([
        [
          'third_peak',
          { name: 'Third Peak', stacks: 1, definition: peak as never },
        ],
      ]),
    });
    const result = search(state, config);
    expect(result.recommendation?.skill.key).toBe('wait');
    expect(explainPlayRules(state, config, undefined, result)).toEqual([]);
  });

  it('does not blame a rule for a skill that was unplayable anyway', () => {
    const dear = { ...fuse, qiCost: 500 };
    const config = applyPlayRules(
      { ...baseConfig, skills: [dear, wait] },
      { skillRules: [never(dear)], keptBuffs: [] },
    );
    const state = start();
    expect(
      explainPlayRules(state, config, undefined, search(state, config)),
    ).toEqual([]);
  });
});

describe('buff upkeep', () => {
  const keepFocus = [{ key: 'inner_focus', label: 'Inner Focus' }];

  it('refreshes a kept buff the search would otherwise ignore', () => {
    // Focus only helps Control, which this craft does not need.
    expect(search(start(1), baseConfig).recommendation?.skill.key).toBe('fuse');
    expect(
      search(start(1), withRules([], keepFocus)).recommendation?.skill.key,
    ).toBe('center');
  });

  it('finishes the craft instead of refreshing', () => {
    const state = new CraftingState({ ...start(1), completion: 950 });
    expect(
      search(state, withRules([], keepFocus)).recommendation?.skill.key,
    ).toBe('fuse');
  });

  it('reports a kept buff that no allowed skill can hold', () => {
    const config = withRules([never(center)], keepFocus);
    const state = start(1);
    expect(
      explainPlayRules(state, config, undefined, search(state, config)),
    ).toEqual([{ kind: 'upkeepUnavailable', labels: ['Inner Focus'] }]);
  });
});

describe('stored rules', () => {
  it('drops malformed entries and keeps the last rule per skill', () => {
    expect(
      normalizeSkillRules([
        null,
        { key: '', rule: 'never' },
        { key: 'fuse', label: 'Fuse', rule: 'sometimes' },
        { key: 'fuse', label: 'Fuse', rule: 'opener' },
        { key: 'fuse', label: 'Fuse', rule: 'never' },
      ]),
    ).toEqual([{ key: 'fuse', label: 'Fuse', rule: 'never' }]);
    expect(normalizeSkillRules('never')).toEqual([]);
  });

  it('changes the staleness signature with the rule, not with its order', () => {
    const a = never(fuse);
    const b = never(center);
    const signature = (skillRules: SkillRule[]): string =>
      playRulesSignature({ skillRules, keptBuffs: [] });
    expect(signature([a, b])).toBe(signature([b, a]));
    expect(signature([a])).not.toBe(signature([{ ...a, rule: 'opener' }]));
  });

  it('offers the opener rule and upkeep only for skills that grant buffs', () => {
    expect(buildPlayRuleCatalog(baseConfig.skills)).toEqual({
      skills: [
        { key: 'fuse', label: 'Fuse', grantsBuff: false },
        { key: 'center', label: 'Center', grantsBuff: true },
        { key: 'wait', label: 'Wait', grantsBuff: false },
      ],
      buffs: [{ key: 'inner_focus', label: 'Inner Focus' }],
    });
  });
});
