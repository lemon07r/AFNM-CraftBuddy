import { getModApiCritConversion } from '../modContent/modApiProviders';
import {
  applySkill,
  calculateExpectedCritMultiplier,
  CraftingState,
  type OptimizerConfig,
  type SkillDefinition,
} from '../optimizer';
import { BuffType } from '../optimizer/state';
import { setCritConversion } from '../optimizer/gameTypes';

const install = (calculateCraftingOvercrit: unknown): void => {
  (global as any).window = { modAPI: { utils: { calculateCraftingOvercrit } } };
};

describe('crit conversion rates', () => {
  const originalWindow = (global as any).window;
  afterEach(() => {
    (global as any).window = originalWindow;
    setCritConversion();
  });

  it('reads both rates through a random overcrit chain', () => {
    let critCount = 1;
    install((chance: number, multiplier: number, overcrit: number) => {
      critCount += 1;
      const perCrit =
        multiplier +
        Math.max(0, chance - 100) * 2 +
        Math.max(0, overcrit - 90) * 4;
      return { multiplier: (perCrit / 100) * critCount, critCount };
    });
    expect(getModApiCritConversion()).toEqual({
      perExcessChance: 2,
      perExcessOvercrit: 4,
    });
  });

  it.each([
    ['missing', undefined],
    ['malformed', () => ({})],
    [
      'throwing',
      () => {
        throw new Error('changed signature');
      },
    ],
  ])('falls back to the 0.7.27 rates when the helper is %s', (_, helper) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    install(helper);
    expect(getModApiCritConversion()).toEqual({
      perExcessChance: 1.5,
      perExcessOvercrit: 2.5,
    });
    warn.mockRestore();
  });

  it('drops memoized expectations when the rates change', () => {
    expect(calculateExpectedCritMultiplier(200, 200, 10)).toBeCloseTo(
      3.5 * 1.101,
      12,
    );
    setCritConversion({ perExcessChance: 3, perExcessOvercrit: 5 });
    expect(calculateExpectedCritMultiplier(200, 200, 10)).toBeCloseTo(
      5 * 1.101,
      12,
    );
  });

  it('follows the config of each action, whatever ran before it', () => {
    const fuse = {
      name: 'Fuse',
      key: 'fuse',
      type: 'fusion',
      actionKind: 'skill',
      qiCost: 0,
      stabilityCost: 0,
      successChance: 1,
      baseCompletionGain: 100,
      basePerfectionGain: 0,
      stabilityGain: 0,
      maxStabilityChange: 0,
      buffType: BuffType.NONE,
      buffDuration: 0,
      buffMultiplier: 1,
      toxicityCost: 0,
      toxicityCleanse: 0,
      cooldown: 0,
    } as unknown as SkillDefinition;
    const gainAt = (perExcessChance: number): number =>
      applySkill(
        new CraftingState({
          qi: 10,
          stability: 50,
          initialMaxStability: 60,
          critChance: 200,
          critMultiplier: 200,
        }),
        fuse,
        {
          maxQi: 10,
          maxStability: 60,
          baseIntensity: 1,
          baseControl: 1,
          minStability: 0,
          defaultBuffMultiplier: 1,
          skills: [fuse],
          critConversion: { perExcessChance, perExcessOvercrit: 2.5 },
        } as OptimizerConfig,
      )!.completion;
    const first = gainAt(3);
    expect(gainAt(1.5)).toBeLessThan(first);
    expect(gainAt(3)).toBe(first);
  });
});
