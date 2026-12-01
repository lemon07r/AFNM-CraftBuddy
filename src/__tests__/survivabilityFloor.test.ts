import { CraftingState } from '../optimizer/state';
import {
  applySkill,
  calculateActionSurvivabilityFloor,
} from '../optimizer/skills';
import { retargetConfig, retargetSkill } from './fixtures/runtime0717';
import type { BuffDefinition } from '../optimizer/gameTypes';

describe('transition-derived survivability floor', () => {
  it('pays after consuming its cost-reduction buff (old floor 1, transition 0)', () => {
    const ward: BuffDefinition = {
      name: 'Payment ward',
      canStack: false,
      effects: [],
      stats: { stabilityCostReduction: { value: 100 } },
    };
    const state = new CraftingState({
      qi: 100,
      stability: 1,
      buffs: new Map([
        ['payment_ward', { name: ward.name, stacks: 1, definition: ward }],
      ]),
    });
    const skill = retargetSkill({
      qiCost: 0,
      stabilityCost: 10,
      buffCost: { buffName: 'payment_ward', consumeAll: true },
      effects: [{ kind: 'completion', amount: { value: 1 } }],
    });
    const config = retargetConfig(skill);
    expect(applySkill(state, skill, config)!.stability).toBe(0);
    expect(calculateActionSurvivabilityFloor(state, skill, config)).toEqual({
      stability: 0,
      maxStability: 59,
      survivalProbability: 0,
    });
  });

  it.each([100, 50])(
    'includes a %s%% effect mastery before payment (old certain floor 0, transition 16)',
    (percentage) => {
      const state = new CraftingState({ qi: 100, stability: 1 });
      const skill = retargetSkill({
        qiCost: 0,
        stabilityCost: 10,
        masteryEntries: [
          {
            kind: 'effect',
            condition: { kind: 'chance', percentage },
            effects: [{ kind: 'stability', amount: { value: 25 } }],
          },
        ],
        effects: [{ kind: 'completion', amount: { value: 1 } }],
      });
      const config = retargetConfig(skill);
      // Preserve the transition's established mastery EV boundary at 50%.
      expect(applySkill(state, skill, config)!.stability).toBe(
        percentage === 100 ? 16 : 3,
      );
      expect(calculateActionSurvivabilityFloor(state, skill, config)).toEqual({
        stability: percentage === 100 ? 16 : 0,
        maxStability: 59,
        survivalProbability: percentage / 100,
      });
    },
  );

  it('carries signed maximum repair through an equal ordinary buff loss', () => {
    const drain: BuffDefinition = {
      name: 'Maximum drain',
      canStack: false,
      effects: [{ kind: 'maxStability', amount: { value: -10 } }],
    };
    const state = new CraftingState({
      qi: 100,
      stability: 8,
      initialMaxStability: 10,
      buffs: new Map([
        ['maximum_drain', { name: drain.name, stacks: 1, definition: drain }],
      ]),
    });
    const skill = retargetSkill({
      qiCost: 0,
      stabilityCost: 0,
      effects: [{ kind: 'maxStability', amount: { value: 10 } }],
    });
    const config = retargetConfig(skill);
    const next = applySkill(state, skill, config)!;
    expect(next.stability).toBe(8);
    expect(next.maxStability).toBe(9);
    expect(calculateActionSurvivabilityFloor(state, skill, config)).toEqual({
      stability: next.stability,
      maxStability: next.maxStability,
      survivalProbability: 1,
    });
  });

  it.each([0, 0.25, 0.75, 1])(
    'shares the %s success roll across beneficial and harmful technique effects',
    (successChance) => {
      const state = new CraftingState({ qi: 100, stability: 1 });
      const skill = retargetSkill({
        qiCost: 0,
        stabilityCost: 10,
        successChance,
        effects: [
          { kind: 'stability', amount: { value: 20 } },
          { kind: 'stability', amount: { value: -20 } },
        ],
      });
      const config = retargetConfig(skill);
      expect(applySkill(state, skill, config)!.stability).toBe(0);
      expect(calculateActionSurvivabilityFloor(state, skill, config)).toEqual({
        stability: 0,
        maxStability: 59,
        survivalProbability: 0,
      });
    },
  );

  it('branches scalar restoration without changing legacy expected stability', () => {
    const state = new CraftingState({ qi: 100, stability: 1 });
    const skill = retargetSkill({
      qiCost: 0,
      stabilityCost: 10,
      stabilityGain: 20,
      successChance: 0.75,
    });
    const config = retargetConfig(skill);
    expect(applySkill(state, skill, config)!.stability).toBe(6);
    expect(calculateActionSurvivabilityFloor(state, skill, config)).toEqual({
      stability: 0,
      maxStability: 59,
      survivalProbability: 0.75,
    });
  });

  it('counts harmful chance branches as well as beneficial rescue branches', () => {
    const state = new CraftingState({
      qi: 100,
      stability: 5,
      initialMaxStability: 10,
    });
    const skill = retargetSkill({
      qiCost: 0,
      stabilityCost: 0,
      successChance: 0.5,
      effects: [
        {
          kind: 'maxStability',
          amount: { value: -10 },
          condition: { kind: 'chance', percentage: 25 },
        },
        {
          kind: 'stability',
          amount: { value: 20 },
          condition: { kind: 'chance', percentage: 50 },
        },
      ],
    });
    // Only action success AND the maximum-loss proc is fatal; restoration
    // cannot rescue a zero maximum. Live mass = 1 - 0.5 * 0.25.
    expect(
      calculateActionSurvivabilityFloor(state, skill, retargetConfig(skill)),
    ).toEqual({ stability: 0, maxStability: 0, survivalProbability: 0.875 });
  });

  it('retains item no-cleanup stability and the state getter maximum', () => {
    const state = new CraftingState({
      qi: 100,
      stability: 1,
      initialMaxStability: 10,
      items: new Map([['retarget_probe', 1]]),
    });
    const skill = retargetSkill({
      actionKind: 'item',
      qiCost: 0,
      stabilityCost: 0,
      effects: [
        { kind: 'stability', amount: { value: -5 } },
        { kind: 'maxStability', amount: { value: -20 } },
      ],
    });
    const config = retargetConfig(skill);
    const next = applySkill(state, skill, config)!;
    expect(next.stability).toBe(-4);
    expect(next.maxStability).toBe(0);
    expect(calculateActionSurvivabilityFloor(state, skill, config)).toEqual({
      stability: next.stability,
      maxStability: next.maxStability,
      survivalProbability: 0,
    });
  });

  it('does not reuse a forced-success projection for the ordinary action', () => {
    const effects: [] = [];
    const state = new CraftingState({ qi: 100, stability: 1 });
    const skill = retargetSkill({
      qiCost: 0,
      stabilityCost: 10,
      successChance: 0.5,
      effects: [{ kind: 'stability', amount: { value: 20 } }],
    });
    const config = retargetConfig(skill);
    const forced = applySkill(state, skill, config, effects, 0, undefined, 0, {
      successChance: 1,
    })!;
    expect(forced.stability).toBe(11);
    expect(
      calculateActionSurvivabilityFloor(
        state,
        skill,
        config,
        effects,
        undefined,
        forced,
      ),
    ).toEqual({ stability: 0, maxStability: 59, survivalProbability: 0.5 });
  });
});
