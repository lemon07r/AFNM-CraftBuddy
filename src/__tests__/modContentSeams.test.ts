/**
 * Boundary tests for the seams extracted out of `src/modContent/index.ts`
 * during the 6.0.0 split.
 *
 * The point is not to re-test integration behaviour (that lives in the
 * controller/executor suites) but to pin the contract each extracted module now
 * publishes, so a future move cannot quietly change a fingerprint input, a
 * normalisation rule, or a ModAPI probe.
 */

import {
  computeObservedMaxStability,
  convertGameTechniques,
  extractBuffInfo,
  extractCapCandidate,
  unboundedCap,
  findPositiveGameNumber,
  normalizeChance,
  normalizeConditionKey,
  normalizeRuntimeCostPercentage,
  pickPositiveGameNumber,
  resolveCraftTargetsWithDomFallback,
  resolveDomProgressTarget,
  resolveMaxToxicityCap,
  sanitizeNativeCraftingVariables,
  serializeCraftingBuffs,
  serializeQuickAccessInventory,
  serializeTechniqueCooldowns,
  toFiniteNumber,
  toFinitePositiveNumber,
  type InventoryItemLike,
} from '../modContent/craftStateExtraction';
import {
  findFirstFunction,
  getModApiCompletionBonusBuffKey,
  getPathValue,
  normalizeBuffKey,
} from '../modContent/modApiProviders';
import {
  buildOutcomeBands,
  classifyOutcome,
  computeOvercraftExtras,
} from '../optimizer/outcome';
import { integrationDiagnostics } from '../modContent/craftSession';
import type { CraftingBuff, CraftingTechnique } from 'afnm-types';

describe('craftStateExtraction: fingerprint serializers', () => {
  it('serializes buffs order-independently so equal state yields one signature', () => {
    const a = [
      { name: 'Focused Qi', stacks: 2 },
      { name: 'Turbid Qi', stacks: 1 },
    ] as unknown as CraftingBuff[];
    const b = [
      { name: 'turbid qi', stacks: 1 },
      { name: '  Focused Qi ', stacks: 2 },
    ] as unknown as CraftingBuff[];

    expect(serializeCraftingBuffs(a)).toBe(serializeCraftingBuffs(b));
    expect(serializeCraftingBuffs(a)).toBe('focused qi:2|turbid qi:1');
  });

  it('reports no buffs and no cooldowns as an explicit token', () => {
    expect(serializeCraftingBuffs(undefined)).toBe('none');
    expect(serializeCraftingBuffs([])).toBe('none');
    expect(serializeTechniqueCooldowns(undefined)).toBe('none');
    expect(
      serializeTechniqueCooldowns([
        { name: 'Focused Refine', currentCooldown: 0 },
      ] as unknown as CraftingTechnique[]),
    ).toBe('none');
  });

  it('keeps only techniques that are actually on cooldown', () => {
    const techniques = [
      { name: 'Explosive Fusion', currentCooldown: 3 },
      { name: 'Focused Refine', currentCooldown: 0 },
      { name: 'Disciplined Touch', currentCooldown: 1 },
    ] as unknown as CraftingTechnique[];

    expect(serializeTechniqueCooldowns(techniques)).toBe(
      'disciplined_touch:1|explosive_fusion:3',
    );
  });

  it('serializes quick-access stacks and treats a missing item as zero', () => {
    expect(
      serializeQuickAccessInventory(
        ['Qi Pill', 'Missing Pill'],
        [{ name: 'Qi Pill', stacks: 4 }],
      ),
    ).toBe('qi pill:4|missing pill:0');
    expect(serializeQuickAccessInventory(['Qi Pill'], [])).toBe('none');
    // An inventory row without `stacks` is a shape the runtime can produce, so
    // the cast is the point of the case rather than a convenience.
    expect(
      serializeQuickAccessInventory([], [
        { name: 'Qi Pill' },
      ] as unknown as InventoryItemLike[]),
    ).toBe('none');
  });
});

describe('craftStateExtraction: numeric normalisation', () => {
  it('treats a chance above 1 as a percentage', () => {
    expect(normalizeChance(65)).toBeCloseTo(0.65);
    expect(normalizeChance(0.65)).toBeCloseTo(0.65);
    expect(normalizeChance(undefined)).toBe(0);
    expect(normalizeChance(Number.NaN)).toBe(0);
  });

  it('maps the runtime cost baseline of 0 onto the optimizer baseline of 100', () => {
    expect(normalizeRuntimeCostPercentage(0)).toBe(100);
    expect(normalizeRuntimeCostPercentage(undefined)).toBe(100);
    expect(normalizeRuntimeCostPercentage('nonsense')).toBe(100);
    expect(normalizeRuntimeCostPercentage(80)).toBe(80);
  });

  it('folds every runtime condition spelling onto the optimizer key', () => {
    expect(normalizeConditionKey('harmonious')).toBe('positive');
    expect(normalizeConditionKey('Brilliant')).toBe('veryPositive');
    expect(normalizeConditionKey('excellent')).toBe('veryPositive');
    expect(normalizeConditionKey('resistant')).toBe('negative');
    expect(normalizeConditionKey('corrupted')).toBe('veryNegative');
    expect(normalizeConditionKey('balanced')).toBe('neutral');
    expect(normalizeConditionKey(undefined)).toBe('neutral');
    expect(normalizeConditionKey('something new')).toBe('neutral');
  });

  it('separates "finite" from "finite and positive"', () => {
    expect(toFiniteNumber('-5')).toBe(-5);
    expect(toFiniteNumber(0)).toBe(0);
    expect(toFiniteNumber(Infinity)).toBeUndefined();
    expect(toFinitePositiveNumber(0)).toBeUndefined();
    expect(toFinitePositiveNumber('12')).toBe(12);
  });

  it('picks the first positive candidate and otherwise the fallback', () => {
    expect(findPositiveGameNumber([undefined, 0, -1, '9k', 5])).toBe(9000);
    expect(findPositiveGameNumber([undefined, 0])).toBeUndefined();
    expect(pickPositiveGameNumber([null, 0], 60)).toBe(60);
  });

  it('keeps only finite entries when sanitizing native crafting variables', () => {
    expect(
      sanitizeNativeCraftingVariables({
        control: 120,
        intensity: 'nonsense',
        power: '80',
      }),
    ).toEqual({ control: 120, power: 80 });
    expect(
      sanitizeNativeCraftingVariables({ control: 'nonsense' }),
    ).toBeUndefined();
    expect(sanitizeNativeCraftingVariables(null)).toBeUndefined();
  });
});

describe('craftStateExtraction: observed maximum stability', () => {
  it('subtracts the runtime stability penalty from the target', () => {
    expect(
      computeObservedMaxStability({ stabilityPenalty: 15 } as never, 60, 1),
    ).toBe(45);
  });

  it('never reports a negative maximum', () => {
    expect(
      computeObservedMaxStability({ stabilityPenalty: 90 } as never, 60, 1),
    ).toBe(0);
  });

  it('falls back when no target is known', () => {
    expect(computeObservedMaxStability(undefined, 0, 42)).toBe(42);
  });
});

describe('craftStateExtraction: buff info', () => {
  it('reads control and intensity buff durations off live buffs', () => {
    const info = extractBuffInfo([
      { name: 'Control Up', stacks: 3, stats: { control: { value: 0.5 } } },
      { name: 'Inner Fire', stacks: 2, stats: { intensity: { value: 0.25 } } },
    ] as unknown as CraftingBuff[]);
    expect(info).toEqual({
      controlBuffTurns: 3,
      intensityBuffTurns: 2,
      controlBuffMultiplier: 1.5,
      intensityBuffMultiplier: 1.25,
    });
  });

  it('returns the neutral shape when there are no buffs', () => {
    expect(extractBuffInfo(undefined)).toEqual({
      controlBuffTurns: 0,
      intensityBuffTurns: 0,
      controlBuffMultiplier: 1.4,
      intensityBuffMultiplier: 1.4,
    });
  });
});

describe('craftStateExtraction: cap candidates', () => {
  it('reads a cap from a flat value or a nested runtime shape', () => {
    expect(extractCapCandidate({ maxCompletion: 900 }, ['maxCompletion'])).toBe(
      900,
    );
    expect(
      extractCapCandidate({ completion: { flat: 900 } }, ['completion']),
    ).toBe(900);
    expect(
      extractCapCandidate({ completion: { max: 900 } }, ['completion']),
    ).toBe(900);
    expect(
      extractCapCandidate({ completion: 0 }, ['completion']),
    ).toBeUndefined();
    expect(extractCapCandidate(undefined, ['completion'])).toBeUndefined();
  });

  it('keeps extra Perfection bands worth pursuing when the game sets no cap', () => {
    const extraBands = (maxPerfectionCap: number | undefined): number => {
      const bands = buildOutcomeBands({
        targetCompletion: 1000,
        targetPerfection: 1000,
        isSublimeCraft: true,
        maxPerfectionCap,
      });
      return computeOvercraftExtras(
        classifyOutcome(
          { completion: 2300, perfection: 10000, stability: 10 },
          bands,
        ),
        bands,
        { fractional: false },
      ).perfectionBands;
    };
    expect(extraBands(undefined)).toBe(0);
    expect(extraBands(unboundedCap(1000))).toBeGreaterThan(2);
    expect(JSON.parse(JSON.stringify(unboundedCap(1000)))).toBe(
      unboundedCap(1000),
    );
  });
});

describe('craftStateExtraction: DOM progress target', () => {
  const recipeStats = undefined;

  it('ignores a non-positive DOM reading', () => {
    expect(
      resolveDomProgressTarget({
        domTarget: 0,
        cap: 900,
        recipe: undefined,
        recipeStats,
      }),
    ).toBeUndefined();
  });

  it('keeps the DOM reading when no cap fallback applies', () => {
    expect(
      resolveDomProgressTarget({
        domTarget: 500,
        cap: undefined,
        recipe: undefined,
        recipeStats,
      }),
    ).toBe(500);
  });
});

describe('modApiProviders: defensive probes', () => {
  // Jest runs in the `node` environment, so the seams' `window` accesses need a
  // stand-in global - the same pattern the executor suite uses.
  let originalWindow: typeof global.window | undefined;

  beforeEach(() => {
    originalWindow = (global as any).window;
    (global as any).window = {};
  });

  afterEach(() => {
    (global as any).window = originalWindow;
  });

  const setModApi = (modApi: unknown): void => {
    (global as any).window = { modAPI: modApi };
  };

  it('walks a path without throwing on a missing segment', () => {
    expect(getPathValue({ a: { b: { c: 1 } } }, ['a', 'b', 'c'])).toBe(1);
    expect(getPathValue({ a: {} }, ['a', 'b', 'c'])).toBeUndefined();
    expect(getPathValue(undefined, ['a'])).toBeUndefined();
  });

  it('returns the first path that resolves to a function', () => {
    const wanted = (): number => 1;
    const root = { a: { notAFunction: 2 }, b: { fn: wanted } };
    expect(
      findFirstFunction(root, [
        ['a', 'notAFunction'],
        ['b', 'fn'],
      ]),
    ).toBe(wanted);
    expect(findFirstFunction(root, [['nope']])).toBeUndefined();
  });

  it('normalizes a ModAPI buff name the same way craft buffs are keyed', () => {
    expect(normalizeBuffKey('  Completion Bonus ')).toBe('completion_bonus');
    expect(normalizeBuffKey(undefined)).toBe('');
  });

  it('records the ModAPI completion-bonus buff name only when the runtime offers one', () => {
    integrationDiagnostics.usingModApiCompletionBonusBuffName = false;
    setModApi({ utils: { completionBonusBuffName: '   ' } });
    expect(getModApiCompletionBonusBuffKey()).toBeUndefined();
    expect(integrationDiagnostics.usingModApiCompletionBonusBuffName).toBe(
      false,
    );

    setModApi({ utils: { completionBonusBuffName: 'Completion Bonus' } });
    expect(getModApiCompletionBonusBuffKey()).toBe('completion_bonus');
    expect(integrationDiagnostics.usingModApiCompletionBonusBuffName).toBe(
      true,
    );
  });

  it('leaves the toxicity cap alone when the ModAPI getter is missing', () => {
    setModApi(undefined);
    expect(resolveMaxToxicityCap('Qi Condensation', 120)).toBe(120);
  });

  it('prefers the ModAPI toxicity cap and records that it was used', () => {
    integrationDiagnostics.usingModApiMaxToxicityGetter = false;
    setModApi({ utils: { getMaxToxicity: () => 250 } });
    expect(resolveMaxToxicityCap('Qi Condensation', 120)).toBe(250);
    expect(integrationDiagnostics.usingModApiMaxToxicityGetter).toBe(true);
  });

  it('falls back when the ModAPI toxicity getter throws', () => {
    setModApi({
      utils: {
        getMaxToxicity: () => {
          throw new Error('boom');
        },
      },
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveMaxToxicityCap('Qi Condensation', 120)).toBe(120);
    warn.mockRestore();
  });
});

describe('craftStateExtraction: native technique buff gates', () => {
  // Focused Fusion / Focused Refine carry their Focus cost on the native
  // technique's top-level `buffCost`, not in the effects list. The game's own
  // canUseAction gates on that field, so extraction must surface it or the
  // optimizer recommends the action with no Focus buff present.
  let originalWindow: typeof global.window | undefined;

  beforeEach(() => {
    originalWindow = (global as any).window;
    (global as any).window = {};
  });

  afterEach(() => {
    (global as any).window = originalWindow;
  });

  const focusedFusionPayload = {
    name: 'Focused Fusion',
    icon: 'focusedFusion.webp',
    poolCost: 5,
    stabilityCost: 5,
    buffCost: {
      buff: {
        name: 'Focus',
        icon: 'focus.webp',
        canStack: true,
        effectHint: 'Used to activate certain crafting actions.',
        effects: [],
        onFusion: [],
        onRefine: [],
        stacks: 1,
        displayLocation: 'avatar',
      },
      amount: 1,
    },
    successChance: 1,
    cooldown: 0,
    effects: [
      {
        kind: 'completion',
        amount: { value: 2.1, stat: 'intensity', upgradeKey: 'completion' },
      },
    ],
    currentCooldown: 0,
    type: 'fusion',
    realm: 'qiCondensation',
  };

  it('maps a native top-level buffCost onto the extracted skill', () => {
    const skills = convertGameTechniques([
      focusedFusionPayload,
    ] as unknown as CraftingTechnique[]);
    expect(skills).toHaveLength(1);
    expect(skills[0].key).toBe('focused_fusion');
    expect(skills[0].buffCost).toEqual({ buffName: 'focus', amount: 1 });
    expect(skills[0].buffRequirement).toBeUndefined();
  });

  it('maps a native top-level buffRequirement onto the extracted skill', () => {
    const payload = {
      ...focusedFusionPayload,
      name: 'Focused Refine',
      buffCost: undefined,
      buffRequirement: {
        buff: { name: 'Inner Focus' },
        amount: 2,
      },
    };
    const skills = convertGameTechniques([
      payload,
    ] as unknown as CraftingTechnique[]);
    expect(skills[0].buffRequirement).toEqual({
      buffName: 'inner_focus',
      amount: 2,
    });
    expect(skills[0].buffCost).toBeUndefined();
  });

  it('lets a native buffCost win over an effect-scanned gate', () => {
    const payload = {
      ...focusedFusionPayload,
      effects: [
        {
          kind: 'consumeBuff',
          buff: { name: 'Pressure' },
          stacks: { value: 3 },
        },
      ],
    };
    const skills = convertGameTechniques([
      payload,
    ] as unknown as CraftingTechnique[]);
    expect(skills[0].buffCost).toEqual({ buffName: 'focus', amount: 1 });
  });

  it('does not fabricate a pre-action buffCost from an in-effects consumeBuff', () => {
    const payload = {
      ...focusedFusionPayload,
      buffCost: undefined,
      effects: [
        {
          kind: 'consumeBuff',
          buff: { name: 'Stellar Energy' },
          stacks: { value: 1, scaling: 'Stellar Energy' },
        },
      ],
    };
    const skills = convertGameTechniques([
      payload,
    ] as unknown as CraftingTechnique[]);
    expect(skills[0].buffCost).toBeUndefined();
    expect(skills[0].isDisciplinedTouch).toBe(false);
  });
});

describe('craftStateExtraction: resolveCraftTargetsWithDomFallback', () => {
  it('never overwrites explicit Redux targets when DOM shows band-2 nextThreshold or decayed maxStability', () => {
    // Reproduces the reported snapshot.json bug: perfection crossed band 1
    // (5445 >= 4740), so the game HUD denominator jumped to 10.9K (10900)
    // and stability denominator decayed to 56 (60 - 4).
    const resolved = resolveCraftTargetsWithDomFallback({
      hasExplicitCompletionTarget: true,
      hasExplicitPerfectionTarget: true,
      hasExplicitStabilityTarget: true,
      targetCompletion: 4740,
      targetPerfection: 4740,
      targetStability: 60,
      currentMaxStability: 56,
      stabilityPenalty: 4,
      domCompletionTarget: 4740,
      domPerfectionTarget: 10900,
      domStabilityTarget: 56,
      maxCompletionCap: 10902,
      maxPerfectionCap: 10902,
    });

    expect(resolved).toEqual({
      targetCompletion: 4740,
      targetPerfection: 4740,
      targetStability: 60,
      currentMaxStability: 56,
      updated: false,
    });
  });

  it('reconstructs initial targetStability from DOM currentMaxStability + stabilityPenalty only when missing', () => {
    const resolved = resolveCraftTargetsWithDomFallback({
      hasExplicitCompletionTarget: false,
      hasExplicitPerfectionTarget: false,
      hasExplicitStabilityTarget: false,
      targetCompletion: 100,
      targetPerfection: 100,
      targetStability: 60,
      currentMaxStability: 60,
      stabilityPenalty: 4,
      domCompletionTarget: 4740,
      domPerfectionTarget: 4740,
      domStabilityTarget: 56,
    });

    expect(resolved).toEqual({
      targetCompletion: 4740,
      targetPerfection: 4740,
      targetStability: 60,
      currentMaxStability: 56,
      updated: true,
    });
  });
});
