/**
 * TypeScript transition golden guard. Replay the stored inputs, not merely
 * regenerated scenarios. Regenerate with `bun run optimizer:transition-corpus`
 * only after an intentional mechanics change and inspect the expected diff.
 */

import {
  buildDifferentialScenario,
  DIFFERENTIAL_CORPUS_VERSION,
} from './fixtures/differentialCorpus';
import { loadTransitionCorpus } from './fixtures/loadTransitionCorpus';
import { HAN_KEY, hanScenarios, suScenarios } from './fixtures/companions';
import {
  reviveSearchInput,
  serializeSearchInput,
} from '../optimizer/searchBackend';
import {
  applySkill,
  calculateActionSurvivabilityFloor,
  getConditionEffectsForConfig,
} from '../optimizer/skills';
import {
  StabilityProjection,
  type StabilityOutcome,
} from '../optimizer/stability';
import type { BuffDefinition } from '../optimizer/gameTypes';

const corpus = loadTransitionCorpus();

/** JSON round-trip so `undefined` fields are dropped the same way on both sides. */
function serializable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe('TypeScript transition golden corpus', () => {
  it('pins item legality, technique gating and Soulflame transitions', () => {
    const caseFor = (scenario: string, skillKey: string) =>
      corpus.scenarios
        .find((entry) => entry.name === scenario)
        ?.cases.find((entry) => entry.skillKey === skillKey);

    // Item actions must be present, otherwise the pill/reagent golden is
    // vacuous: the corpus used to filter them out entirely.
    expect(
      caseFor('effects-items-step-zero', 'qi_restoring_pill')?.expected,
    ).toBeTruthy();
    expect(
      caseFor('effects-items-step-zero', 'spirit_reagent')?.expected,
    ).toBeTruthy();
    // Reagents are step-0 only, and the per-turn pill budget is enforced.
    expect(
      caseFor('effects-items-pill-budget-spent', 'spirit_reagent')?.expected,
    ).toBeNull();
    expect(
      caseFor('effects-items-pill-budget-spent', 'qi_restoring_pill')?.expected,
    ).toBeNull();
    // A gated technique is illegal without its token and legal with it.
    expect(
      caseFor('effects-gated-technique-locked', 'false_fusion')?.expected,
    ).toBeNull();
    expect(
      caseFor('effects-gated-technique-ready', 'false_fusion')?.expected,
    ).toBeTruthy();
    // Soulflame burns a stack and bites stability every turn.
    const soulflame = caseFor('effects-soulflame-active', 'effect_refine');
    expect(soulflame?.expected?.buffs).toEqual([
      { key: 'soulflame', stacks: 2, internalState: {} },
    ]);
    expect(soulflame?.expected?.perfection).toBeGreaterThan(0);
  });

  it('uses the supported input schema', () => {
    expect(corpus.version).toBe(DIFFERENTIAL_CORPUS_VERSION);
  });

  it.each(corpus.scenarios)('replays $name', (scenario) => {
    const input = reviveSearchInput(scenario.input);
    const replayed = buildDifferentialScenario({
      name: scenario.name,
      state: input.state,
      config: input.config,
      targetCompletion: input.targetCompletion,
      targetPerfection: input.targetPerfection,
      condition: input.currentCondition ?? 'neutral',
    });
    expect(serializable(replayed.cases)).toEqual(scenario.cases);
  });
});

describe('survivability floor over the transition corpus', () => {
  // Branches are not exported by applySkill; observe them here to compare
  // the floor against every cleaned branch and verify reuse without a rerun.
  const finish = StabilityProjection.prototype.finish;
  let projections: StabilityOutcome[][];

  beforeEach(() => {
    projections = [];
    jest
      .spyOn(StabilityProjection.prototype, 'finish')
      .mockImplementation(function (
        this: StabilityProjection,
        maximum,
        decay,
        cleanup,
        visitOutcome,
      ) {
        const outcomes: StabilityOutcome[] = [];
        const result = finish.call(this, maximum, decay, cleanup, (outcome) => {
          outcomes.push(outcome);
          visitOutcome?.(outcome);
        });
        projections.push(outcomes);
        return result;
      });
  });
  afterEach(() =>
    jest.mocked(StabilityProjection.prototype.finish).mockRestore(),
  );

  it.each(corpus.scenarios)('differentially replays $name', (scenario) => {
    const input = reviveSearchInput(scenario.input);
    const effects = getConditionEffectsForConfig(
      input.config,
      input.currentCondition ?? 'neutral',
    );
    for (const entry of scenario.cases) {
      const skill = input.config.skills[entry.skillIndex];
      // Same public invocation as the standalone floor; the golden suite
      // independently pins explicit-target transitions and all persisted fields.
      const next = applySkill(
        input.state,
        skill,
        input.config,
        effects,
        0,
        input.currentCondition,
      );
      const outcomes = projections[projections.length - 1];
      const floor = calculateActionSurvivabilityFloor(
        input.state,
        skill,
        input.config,
        effects,
        input.currentCondition,
      );
      if (!next) {
        expect(floor).toBeNull();
        continue;
      }
      expect(floor).not.toBeNull();
      expect(outcomes.length).toBeGreaterThan(0);
      for (const outcome of outcomes) {
        expect(floor!.stability).toBeLessThanOrEqual(outcome.stability);
        expect(floor!.maxStability).toBeLessThanOrEqual(outcome.maxStability);
      }
      expect(floor!.survivalProbability).toBeCloseTo(
        outcomes.reduce(
          (mass, outcome) =>
            mass + (outcome.stability > 0 ? outcome.probability : 0),
          0,
        ),
        12,
      );
      if (
        outcomes.every(
          (outcome) =>
            outcome.stability === outcomes[0].stability &&
            outcome.maxStability === outcomes[0].maxStability,
        )
      ) {
        expect(floor!.stability).toBeCloseTo(next.stability, 12);
        expect(floor!.maxStability).toBeCloseTo(next.maxStability, 12);
      }
      const count = projections.length;
      expect(
        calculateActionSurvivabilityFloor(
          input.state,
          skill,
          input.config,
          effects,
          input.currentCondition,
          next,
        ),
      ).toEqual(floor);
      expect(projections).toHaveLength(count); // exact reuse, not another execution
    }
  });
});

const inertSampleNames = [
  'baseline-neutral',
  'active-buffs',
  'crit-and-overcrit',
  'cost-modifiers',
  'effects-baseline',
  'effects-buff-stat-contributions',
  'effects-action-type-hooks',
  'effects-conditional-buff-effect',
  'effects-bifang-blaze',
  'effects-azure-depths',
  '0717-mastery-before-cost-failed',
  '0717-chance-mastery-as-is',
  '0717-jade',
  '0719-live-completion',
  '0719-live-perfection',
  '0719-shared-success-independent-conditions',
  'random-effects-0',
  'random-effects-1',
  'random-effects-2',
  'random-effects-3',
  'decree-multi-award',
];

// Resource applications now share runtime semantics: no field masks remain.
const inertScenarios = corpus.scenarios.filter(({ name }) =>
  inertSampleNames.includes(name),
);
const inertCases = inertScenarios.flatMap((scenario) =>
  scenario.cases.flatMap(({ skillIndex, skillKey }) =>
    (['su', 'han'] as const).map((companion) => ({
      scenario,
      skillIndex,
      companion,
      name: `${scenario.name}/${skillKey}/${companion}`,
    })),
  ),
);

describe('inert companion corpus differential', () => {
  it('has legal actions to compare across the curated transition scenarios', () => {
    expect(inertScenarios.map(({ name }) => name)).toEqual(
      expect.arrayContaining(inertSampleNames),
    );
    for (const scenario of inertScenarios) {
      expect(scenario.cases.some(({ expected }) => expected !== null)).toBe(
        true,
      );
    }
  });
  it.each(inertCases)(
    'preserves the full persisted transition and listener state: $name',
    ({ scenario, skillIndex, companion }) => {
      const input = reviveSearchInput(scenario.input);
      const skill = input.config.skills[skillIndex];
      const observer: BuffDefinition = {
        name: 'Differential observer',
        canStack: false,
        effects: [],
        triggeredEffects: (
          [
            'completionGained',
            'perfectionGained',
            'stabilityRestored',
            'stabilitySpent',
            'poolRestored',
            'poolSpent',
          ] as const
        ).map((trigger) => ({
          trigger,
          effects: [
            {
              kind: 'setState',
              key: `${trigger}Amount`,
              mode: 'add',
              value: { value: 1, eqn: 'amount' },
            },
            {
              kind: 'setState',
              key: `${trigger}Calls`,
              mode: 'add',
              value: { value: 1 },
            },
          ],
        })),
      };
      const buffs = new Map(input.state.buffs);
      buffs.set('differential_observer', {
        name: observer.name,
        stacks: 1,
        definition: observer,
      });
      const state = input.state.copy({
        step: input.state.step - (input.state.step % 3),
        buffs,
      });
      const held = new Map(buffs);
      const entry =
        companion === 'su'
          ? Array.from(suScenarios()[0].state.buffs.entries())[0]
          : ([
              HAN_KEY,
              {
                ...hanScenarios()[0].state.buffs.get(HAN_KEY)!,
                definition: {
                  ...hanScenarios()[0].state.buffs.get(HAN_KEY)!.definition!,
                  additionalVariables: {
                    preventedStabilityLosses: 0,
                    preventionLimit: 0,
                  },
                },
              },
            ] as const);
      held.set(entry[0], entry[1]);
      const transition = (start: typeof state) =>
        applySkill(
          start,
          skill,
          input.config,
          getConditionEffectsForConfig(input.config, input.currentCondition),
          input.targetCompletion,
          input.currentCondition,
          input.targetPerfection,
        );
      const bare = transition(state);
      const actual = transition(state.copy({ buffs: held }));
      expect(Boolean(actual)).toBe(Boolean(bare));
      if (!actual || !bare) return;
      const comparable = (next: NonNullable<typeof actual>) => {
        const comparedBuffs = new Map(next.buffs);
        comparedBuffs.delete(entry[0]);
        const persisted = serializeSearchInput({
          ...input,
          state: next.copy({ buffs: comparedBuffs }),
        }).state;
        return persisted;
      };
      expect(comparable(actual)).toEqual(comparable(bare));
    },
  );
});
