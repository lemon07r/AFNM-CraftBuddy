import { BuffType, CraftingState } from '../optimizer/state';
import { findBestSkill, lookaheadSearch } from '../optimizer/search';
import {
  applySkill,
  getConditionEffectsForConfig,
  type OptimizerConfig,
  type SkillDefinition,
} from '../optimizer/skills';
import { buildCanonicalNativeVariables } from '../optimizer/nativeVariables';
import { hydrateHarmonyData } from '../modContent/harmonyState';
import {
  buildOptimizerReplaySnapshotWithHistory,
  buildConfigSnapshot,
  buildResultSnapshot,
  buildStateSnapshot,
  replayOptimizerSnapshot,
  reviveConfigSnapshot,
  reviveStateSnapshot,
  type OptimizerReplayInputSnapshot,
  type OptimizerReplayTurnSnapshot,
} from '../modContent/replaySnapshot';
import {
  freezeSearchClock,
  FIXED_WORK_CLOCK_MS,
  getReplaySearchInput,
  loadOptimizerReplaySnapshot,
  withFixedWork,
} from './fixtures/replaySnapshots';

freezeSearchClock();

function createSkill(
  overrides: Partial<SkillDefinition> = {},
): SkillDefinition {
  return {
    name: 'Custom Skill',
    key: 'custom_skill',
    qiCost: 0,
    stabilityCost: 0,
    baseCompletionGain: 0,
    basePerfectionGain: 0,
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1,
    type: 'support',
    ...overrides,
  };
}

function createForgeConfig(
  skills: SkillDefinition[],
  overrides: Partial<OptimizerConfig> = {},
): OptimizerConfig {
  return {
    maxQi: 400,
    maxStability: 60,
    maxCompletion: 200,
    maxPerfection: 200,
    baseIntensity: 12,
    baseControl: 16,
    minStability: 0,
    defaultBuffMultiplier: 1.4,
    skills,
    isSublimeCraft: true,
    craftingType: 'forge',
    targetMultiplier: 2,
    ...overrides,
  };
}

function createReplayInputSnapshot(
  overrides: Partial<OptimizerReplayInputSnapshot> = {},
): OptimizerReplayInputSnapshot {
  const {
    targets,
    caps,
    conditions,
    searchConfig,
    settings,
    state,
    config,
    context,
    ...rest
  } = overrides;

  return {
    createdAt: '2026-03-20T12:00:00.000Z',
    searchEpoch: 1,
    lookaheadDepth: 4,
    targets: {
      completion: 100,
      perfection: 100,
      stability: 60,
      ...(targets ?? {}),
    },
    caps: {
      maxCompletionCap: null,
      maxPerfectionCap: null,
      ...(caps ?? {}),
    },
    conditions: {
      current: 'neutral',
      forecast: ['neutral', 'neutral', 'neutral'],
      normalizedForecast: ['neutral', 'neutral', 'neutral'],
      ...(conditions ?? {}),
    },
    searchConfig: {
      timeBudgetMs: FIXED_WORK_CLOCK_MS,
      maxNodes: 20_000,
      beamWidth: 8,
      goalPriorityBias: 0,
      ...(searchConfig ?? {}),
    },
    settings: {
      lookaheadDepth: 4,
      searchTimeBudgetMs: 250,
      searchMaxNodes: 20_000,
      searchBeamWidth: 8,
      searchGoalPriorityBias: 0,
      compactMode: false,
      panelVisible: true,
      ...(settings ?? {}),
    },
    state: {
      step: 0,
      ...(state ?? {}),
    },
    config: {
      skills: [],
      ...(config ?? {}),
    },
    context: {
      recipeName: 'Test Recipe',
      craftingType: 'forge',
      craftingTypeSource: 'test',
      isSublimeCraft: false,
      sublimeTargetMultiplier: 1,
      sublimeDetectionSignals: [],
      targetStabilityAtSearchStart: 60,
      integration: {},
      rawCraftContext: {},
      ...(context ?? {}),
    },
    ...rest,
  };
}

function createReplayTurnSnapshot(
  sequence: number,
  overrides: Partial<OptimizerReplayTurnSnapshot> = {},
): OptimizerReplayTurnSnapshot {
  const input =
    overrides.input ??
    createReplayInputSnapshot({
      createdAt: `2026-03-20T12:00:0${sequence}.000Z`,
      searchEpoch: sequence,
      state: { step: sequence - 1 },
    });

  return {
    sequence,
    step: sequence - 1,
    capturedAt: input.createdAt,
    stateFingerprint: `fingerprint-${sequence}`,
    autoCraft: {
      policy: 'techniquesOnly',
      armed: false,
      phase: 'off',
      tone: 'neutral',
      statusTitle: 'Auto mode off',
      statusDetail: 'Auto mode is idle.',
      lastActionName: null,
      canArm: true,
      canStop: false,
      isRunning: false,
      stopRequested: false,
    },
    input,
    ...overrides,
  };
}

afterEach(() => {});

describe('modContent harmony hydration', () => {
  it('hydrates forge heat from native variables when progress harmony data is missing', () => {
    const buffs = new Map<string, { name: string; stacks: number }>([
      ['heat', { name: 'Heat', stacks: 0 }],
    ]);

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'forge',
      progressHarmonyData: undefined,
      nativeVariables: {
        Heat: 1,
        pool: 266.9,
      },
      buffs: buffs as any,
    });

    expect(result.source).toBe('nativeVariables');
    expect(result.harmonyData?.forgeWorks?.heat).toBe(1);
    expect(result.harmonyData?.recommendedTechniqueTypes).toEqual(['fusion']);
  });

  it('hydrates forge heat from tracked buffs when native variables are unavailable', () => {
    const buffs = new Map<string, { name: string; stacks: number }>([
      ['heat', { name: 'Heat', stacks: 4 }],
    ]);

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'forge',
      progressHarmonyData: undefined,
      nativeVariables: undefined,
      buffs: buffs as any,
    });

    expect(result.source).toBe('buffs');
    expect(result.harmonyData?.forgeWorks?.heat).toBe(4);
    expect(result.harmonyData?.recommendedTechniqueTypes).toEqual(['fusion']);
  });

  it('keeps the previous heat band at heat 1, where the runtime skips its refresh', () => {
    const buffs = new Map<string, { name: string; stacks: number }>([
      ['heat_(low)', { name: 'Heat (Low)', stacks: 1 }],
    ]);

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'forge',
      progressHarmonyData: {
        forgeWorks: { heat: 1 },
        recommendedTechniqueTypes: ['fusion'],
      },
      buffs: buffs as any,
    });

    expect(result.harmonyData?.forgeWorks).toEqual({
      heat: 1,
      lastBuffedHeat: 2,
    });
  });

  it('keeps the previous heat band at heat 1 when hydrating from native variables', () => {
    const buffs = new Map<string, { name: string; stacks: number }>([
      ['heat_(low)', { name: 'Heat (Low)', stacks: 1 }],
    ]);

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'forge',
      nativeVariables: { Heat: 1 },
      buffs: buffs as any,
    });

    expect(result.source).toBe('nativeVariables');
    expect(result.harmonyData?.forgeWorks).toEqual({
      heat: 1,
      lastBuffedHeat: 2,
    });
  });

  it('preserves authoritative non-forge harmony data from progressState', () => {
    const progressHarmonyData = {
      alchemicalArts: {
        charges: ['fusion', 'refine'] as const,
        lastCombo: ['fusion', 'refine', 'support'] as const,
      },
      recommendedTechniqueTypes: ['support'] as const,
      additionalData: {
        alchemicalReactionModifiers: {
          stabilityCostReduction: 25,
        },
      },
    };

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'alchemical',
      progressHarmonyData: progressHarmonyData as any,
      nativeVariables: undefined,
      buffs: undefined,
    });

    expect(result.source).toBe('progressState');
    expect(result.harmonyData).toEqual(progressHarmonyData);
    expect(result.harmonyData).not.toBe(progressHarmonyData);
  });

  it('seeds absent Eccentric Decree state from the live bars, not zero', () => {
    // 0.7.6's processEffect/onBarChange seed from progressState.completion /
    // .perfection. Anchoring at zero would let the first observed turn claim
    // harmony for progress made before CraftBuddy attached to the craft.
    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'eccentricDecree',
      progressHarmonyData: { recommendedTechniqueTypes: ['fusion'] } as any,
      completion: 40.7,
      perfection: 30.2,
    });

    expect(result.source).toBe('progressState');
    expect(result.harmonyData?.eccentricDecree).toEqual({
      focusedBar: 'completion',
      lastCompletion: 40,
      lastPerfection: 30,
    });
  });

  it('never overwrites Eccentric Decree state the runtime already reported', () => {
    const progressHarmonyData = {
      eccentricDecree: {
        focusedBar: 'perfection' as const,
        lastCompletion: 120,
        lastPerfection: 80,
      },
      recommendedTechniqueTypes: ['refine'] as const,
    };

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'eccentricDecree',
      progressHarmonyData: progressHarmonyData as any,
      completion: 5,
      perfection: 5,
    });

    expect(result.harmonyData?.eccentricDecree).toEqual(
      progressHarmonyData.eccentricDecree,
    );
  });

  it('preserves Enhancing Echo attunement reported by the runtime', () => {
    const progressHarmonyData = {
      enhancingEcho: { attunedType: 'refine' as const },
      recommendedTechniqueTypes: ['refine'] as const,
    };

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'enhancingEcho',
      progressHarmonyData: progressHarmonyData as any,
    });

    expect(result.harmonyData?.enhancingEcho).toEqual({
      attunedType: 'refine',
    });
  });

  it('leaves other harmonies alone when Eccentric Decree state is absent', () => {
    const progressHarmonyData = {
      recommendedTechniqueTypes: ['support'] as const,
    };

    const result = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'alchemical',
      progressHarmonyData: progressHarmonyData as any,
      completion: 40,
      perfection: 30,
    });

    expect(result.harmonyData?.eccentricDecree).toBeUndefined();
  });
});

describe('canonical native variables', () => {
  it('removes mirrored state, buff, and forge-heat values while preserving supplemental stats', () => {
    const buffs = new Map<string, { name: string; stacks: number }>([
      ['tidal_current', { name: 'Tidal Current', stacks: 1 }],
    ]);

    const canonical = buildCanonicalNativeVariables({
      nativeVariables: {
        pool: 266.9,
        completion: 0,
        stability: 60,
        Heat: 1,
        comboMeter: 2,
        control: -2412,
        intensity: 252,
        resistance: 5,
        itemEffectiveness: 10,
        'Tidal Current': 1,
      },
      buffs: buffs as any,
      harmonyData: {
        forgeWorks: { heat: 1 },
        recommendedTechniqueTypes: ['fusion'],
        additionalData: {
          comboMeter: 2,
        },
      },
    });

    expect(canonical).toEqual({
      control: -2412,
      intensity: 252,
      resistance: 5,
      itemEffectiveness: 10,
    });
  });
});

describe('optimizer replay state snapshots', () => {
  it('includes harmony data and the harmony data source', () => {
    const state = new CraftingState({
      qi: 200,
      stability: 60,
      initialMaxStability: 60,
      completion: 0,
      perfection: 0,
      harmony: -10,
      harmonyData: {
        forgeWorks: { heat: 2 },
        recommendedTechniqueTypes: ['fusion'],
      },
    });

    const snapshot = buildStateSnapshot(state, 'nativeVariables');

    expect(snapshot).toMatchObject({
      harmony: -10,
      harmonyDataSource: 'nativeVariables',
      harmonyData: {
        forgeWorks: { heat: 2 },
        recommendedTechniqueTypes: ['fusion'],
      },
    });
  });

  it('preserves active buff definitions needed for replay parity', () => {
    const state = new CraftingState({
      qi: 200,
      stability: 60,
      initialMaxStability: 60,
      completion: 0,
      perfection: 0,
      buffs: new Map([
        [
          'tidal_current',
          {
            name: 'Tidal Current',
            stacks: 1,
            definition: {
              name: 'Tidal Current',
              canStack: true,
              stats: {
                control: {
                  value: 20,
                },
              },
              effects: [],
            },
          },
        ],
      ]),
    });

    const snapshot = buildStateSnapshot(state, 'progressState');

    expect(snapshot).toMatchObject({
      buffs: {
        tidal_current: {
          name: 'Tidal Current',
          stacks: 1,
          definition: {
            name: 'Tidal Current',
            stats: {
              control: {
                value: 20,
              },
            },
          },
        },
      },
    });
  });

  it('preserves mastery and granted buff data in config snapshots', () => {
    const config = createForgeConfig([
      createSkill({
        name: 'Mastered Refine',
        key: 'mastered_refine',
        type: 'refine',
        basePerfectionGain: 1,
        scalesWithControl: true,
        nativeTechnique: {
          name: 'Mastered Refine',
          currentCooldown: 0,
        },
        mastery: {
          controlBonus: 0.25,
        },
        masteryEntries: [
          {
            kind: 'upgrade',
            upgradeKey: 'perfection',
            change: 0.5,
          },
        ],
        grantedBuff: {
          name: 'Refinement Edge',
          canStack: true,
          stats: {
            control: {
              value: 10,
            },
          },
          effects: [],
        },
      }),
    ]);

    const snapshot = buildConfigSnapshot(config);

    expect((snapshot.skills as Record<string, unknown>[])[0]).toMatchObject({
      key: 'mastered_refine',
      mastery: {
        controlBonus: 0.25,
      },
      masteryEntries: [
        {
          kind: 'upgrade',
          upgradeKey: 'perfection',
          change: 0.5,
        },
      ],
      grantedBuff: {
        name: 'Refinement Edge',
      },
      nativeTechnique: {
        name: 'Mastered Refine',
        currentCooldown: 0,
      },
    });
  });

  it('round-trips runtime-shaped config and state without changing the recommendation', () => {
    const config = createForgeConfig([
      createSkill({
        name: 'Heat Builder',
        key: 'heat_builder',
        type: 'fusion',
        qiCost: 0,
        stabilityCost: 10,
        baseCompletionGain: 1,
        scalesWithIntensity: true,
      }),
      createSkill({
        name: 'Mastered Refine',
        key: 'mastered_refine',
        type: 'refine',
        qiCost: 0,
        stabilityCost: 10,
        effects: [
          {
            kind: 'perfection',
            amount: {
              value: 1,
              stat: 'control',
              upgradeKey: 'perfection',
            },
          },
        ] as any,
        masteryEntries: [
          {
            kind: 'upgrade',
            upgradeKey: 'perfection',
            change: 0.5,
          },
        ],
      }),
    ]);
    const state = new CraftingState({
      qi: 200,
      stability: 60,
      initialMaxStability: 60,
      completion: 0,
      perfection: 0,
      harmony: 50,
      buffs: new Map([
        [
          'tidal_current',
          {
            name: 'Tidal Current',
            stacks: 1,
            definition: {
              name: 'Tidal Current',
              canStack: true,
              stats: {
                control: {
                  value: 50,
                },
              },
              effects: [],
            },
          },
        ],
      ]),
      harmonyData: {
        forgeWorks: { heat: 5 },
        recommendedTechniqueTypes: ['refine'],
      },
    });

    const direct = lookaheadSearch(
      state,
      config,
      100,
      100,
      4,
      'neutral',
      ['neutral', 'neutral', 'neutral'],
      { timeBudgetMs: FIXED_WORK_CLOCK_MS, maxNodes: 100000, beamWidth: 8 },
    );

    const replayed = lookaheadSearch(
      reviveStateSnapshot(buildStateSnapshot(state, 'progressState')),
      reviveConfigSnapshot(buildConfigSnapshot(config)),
      100,
      100,
      4,
      'neutral',
      ['neutral', 'neutral', 'neutral'],
      { timeBudgetMs: FIXED_WORK_CLOCK_MS, maxNodes: 100000, beamWidth: 8 },
    );

    expect(direct.recommendation?.skill.key).toBe('mastered_refine');
    expect(replayed.recommendation?.skill.key).toBe(
      direct.recommendation?.skill.key,
    );
  });

  it('serializes automatic resolution without an executable recommendation', () => {
    const snapshot = buildResultSnapshot({
      status: 'autoResolved',
      recommendation: null,
      alternativeSkills: [],
      isTerminal: true,
      targetsMet: false,
      optimalRotation: [],
      expectedFinalState: {
        completion: 90,
        perfection: 40,
        stability: 17,
        maxStability: 60,
        qi: 100,
        turnsRemaining: 0,
        projectedSuccessChance: 0.69,
      },
      searchMetrics: {
        nodesExplored: 1,
        cacheHits: 0,
        timeTakenMs: 1,
        depthReached: 1,
      },
    });

    expect(snapshot).toMatchObject({
      status: 'autoResolved',
      recommendation: null,
      expectedFinalState: {
        projectedSuccessChance: 0.69,
      },
    });
  });

  it.each([undefined, 0])(
    'serializes metrics with or without a legacy pruned field (%s)',
    (pruned) => {
      const searchMetrics = {
        nodesExplored: 1,
        cacheHits: 0,
        timeTakenMs: 1,
        depthReached: 1,
        ...(pruned === undefined ? {} : { pruned }),
      };
      const snapshot = buildResultSnapshot({
        status: 'autoResolved',
        recommendation: null,
        alternativeSkills: [],
        isTerminal: true,
        targetsMet: false,
        searchMetrics,
      });

      expect(snapshot.searchMetrics).toEqual(searchMetrics);
    },
  );

  it('tolerates retired recommendation chance fields in old result payloads', () => {
    const recommendation = {
      skill: createSkill(),
      expectedGains: { completion: 0, perfection: 0, stability: 0 },
      immediateGains: { completion: 0, perfection: 0, stability: 0 },
      effectiveCosts: { qi: 0, stability: 0 },
      score: 0,
      reasoning: '',
      projectedSuccessChance: 0.5,
    };
    const snapshot = buildResultSnapshot({
      status: 'live',
      recommendation,
      alternativeSkills: [recommendation],
      isTerminal: false,
      targetsMet: false,
    });

    expect(snapshot.recommendation).not.toHaveProperty(
      'projectedSuccessChance',
    );
    expect(snapshot.alternatives).toEqual([snapshot.recommendation]);
  });

  it('keeps the current turn plus the newest bounded previous turns', () => {
    const turn1 = createReplayTurnSnapshot(1, {
      completedAt: '2026-03-20T12:00:01.000Z',
    });
    const turn2 = createReplayTurnSnapshot(2, {
      completedAt: '2026-03-20T12:00:02.000Z',
    });
    const turn3 = createReplayTurnSnapshot(3, {
      completedAt: '2026-03-20T12:00:03.000Z',
    });
    const currentTurn = createReplayTurnSnapshot(4, {
      completedAt: '2026-03-20T12:00:04.000Z',
      output: {
        recommendation: {
          skill: {
            key: 'forceful_stabilize',
            name: 'Forceful Stabilize',
            type: 'support',
          },
        },
      },
    });

    const { snapshot, previousTurns, droppedTurns } =
      buildOptimizerReplaySnapshotWithHistory({
        currentTurn,
        previousTurns: [turn1, turn2, turn3],
        maxTurns: 3,
        maxBytes: 200_000,
      });

    expect(snapshot.turn).toMatchObject({
      sequence: 4,
      step: 3,
      stateFingerprint: 'fingerprint-4',
    });
    expect(snapshot.recentTurns).toMatchObject({
      maxTurns: 3,
      visibleTurnCount: 3,
      droppedTurns: 1,
    });
    expect(previousTurns.map((turn) => turn.sequence)).toEqual([2, 3]);
    expect(
      snapshot.recentTurns?.previousTurns.map((turn) => turn.sequence),
    ).toEqual([2, 3]);
    expect(droppedTurns).toBe(1);
  });

  it('drops the oldest previous turns when the bundle exceeds the byte cap', () => {
    const oversizedNote = 'x'.repeat(12_000);
    const turn1 = createReplayTurnSnapshot(1, {
      completedAt: '2026-03-20T12:00:01.000Z',
      output: { oversizedNote },
    });
    const turn2 = createReplayTurnSnapshot(2, {
      completedAt: '2026-03-20T12:00:02.000Z',
      output: { oversizedNote },
    });
    const currentTurn = createReplayTurnSnapshot(3, {
      completedAt: '2026-03-20T12:00:03.000Z',
      output: {
        recommendation: {
          skill: {
            key: 'simple_fusion',
            name: 'Simple Fusion',
            type: 'fusion',
          },
        },
      },
    });

    const { snapshot, previousTurns, droppedTurns } =
      buildOptimizerReplaySnapshotWithHistory({
        currentTurn,
        previousTurns: [turn1, turn2],
        maxTurns: 4,
        maxBytes: 4_000,
      });

    expect(snapshot.turn?.sequence).toBe(3);
    expect(previousTurns).toEqual([]);
    expect(snapshot.recentTurns?.previousTurns).toEqual([]);
    expect(snapshot.recentTurns?.visibleTurnCount).toBe(1);
    expect(droppedTurns).toBe(2);
  });
});

describe('integration regression - forge heat parity', () => {
  it('uses hydrated forge heat from native variables to recommend fusion before refine', () => {
    const simpleFusion = createSkill({
      name: 'Simple Fusion',
      key: 'simple_fusion',
      type: 'fusion',
      qiCost: 0,
      stabilityCost: 10,
      baseCompletionGain: 1,
      scalesWithIntensity: true,
    });
    const simpleRefine = createSkill({
      name: 'Simple Refine',
      key: 'simple_refine',
      type: 'refine',
      qiCost: 18,
      stabilityCost: 10,
      basePerfectionGain: 1,
      scalesWithControl: true,
    });
    const config = createForgeConfig([simpleFusion, simpleRefine]);

    const buffs = new Map<string, { name: string; stacks: number }>([
      ['heat', { name: 'Heat', stacks: 0 }],
    ]);
    const { harmonyData } = hydrateHarmonyData({
      isSublimeCraft: true,
      craftingType: 'forge',
      progressHarmonyData: undefined,
      nativeVariables: { Heat: 0, pool: 400, completion: 50 },
      buffs: buffs as any,
    });

    const state = new CraftingState({
      qi: 400,
      stability: 60,
      initialMaxStability: 60,
      completion: 50,
      perfection: 0,
      harmony: 0,
      harmonyData,
      nativeVariables: buildCanonicalNativeVariables({
        nativeVariables: { Heat: 0, pool: 400, completion: 50 },
        buffs: buffs as any,
      }),
    });

    const result = lookaheadSearch(
      state,
      config,
      100,
      100,
      6,
      'neutral',
      ['neutral', 'neutral', 'neutral'],
      { timeBudgetMs: FIXED_WORK_CLOCK_MS, maxNodes: 200000, beamWidth: 8 },
    );

    expect(result.recommendation).not.toBeNull();
    expect(result.recommendation?.skill.type).toBe('fusion');
  });

  it('still recommends fusion at heat=0 for snapshot-style invasive skills', () => {
    const invasiveFusion = createSkill({
      name: 'Invasive Fusion',
      key: 'invasive_fusion',
      type: 'fusion',
      qiCost: 12,
      stabilityCost: 17,
      successChance: 1,
      baseCompletionGain: 3.5,
      buffType: 1 as any,
      buffDuration: 5,
      buffMultiplier: 1.1,
      scalesWithIntensity: true,
      effects: [
        {
          kind: 'completion',
          amount: {
            value: 3.5,
            stat: 'intensity',
            upgradeKey: 'completion',
          },
        },
        {
          kind: 'createBuff',
          condition: {
            kind: 'chance',
            percentage: 25,
          },
          buff: {
            name: 'Fusion Invasion',
            canStack: false,
            stats: {
              intensity: {
                value: -0.3,
                stat: 'intensity',
                upgradeKey: 'debuffIntensity',
              },
            },
            effects: [
              {
                kind: 'addStack',
                stacks: { value: -1 },
              },
            ],
            stacks: 1,
            displayLocation: 'avatar',
          },
          stacks: { value: 3 },
        },
        {
          kind: 'completion',
          condition: {
            kind: 'chance',
            percentage: 10,
          },
          amount: {
            value: 0.8,
            stat: 'intensity',
          },
        },
      ] as any,
    });
    const invasiveRefine = createSkill({
      name: 'Invasive Refine',
      key: 'invasive_refine',
      type: 'refine',
      qiCost: 12,
      stabilityCost: 17,
      successChance: 1,
      basePerfectionGain: 0.8,
      buffType: 1 as any,
      buffDuration: 5,
      buffMultiplier: 1.1,
      scalesWithControl: true,
      effects: [
        {
          kind: 'perfection',
          amount: {
            value: 3.5,
            stat: 'control',
            upgradeKey: 'perfection',
          },
        },
        {
          kind: 'createBuff',
          condition: {
            kind: 'chance',
            percentage: 25,
          },
          buff: {
            name: 'Refinement Invasion',
            canStack: false,
            stats: {
              control: {
                value: -0.3,
                stat: 'control',
                upgradeKey: 'debuffControl',
              },
            },
            effects: [
              {
                kind: 'addStack',
                stacks: { value: -1 },
              },
            ],
            stacks: 1,
            displayLocation: 'avatar',
          },
          stacks: { value: 3 },
        },
        {
          kind: 'perfection',
          condition: {
            kind: 'chance',
            percentage: 10,
          },
          amount: {
            value: 0.8,
            stat: 'control',
          },
        },
      ] as any,
    });
    const config = createForgeConfig([invasiveFusion, invasiveRefine], {
      maxQi: 266.9,
      maxCompletion: 45537,
      maxPerfection: 45537,
      maxToxicity: 160,
      baseIntensity: 253,
      baseControl: 269,
      defaultBuffMultiplier: 1.1,
      targetMultiplier: 17.58185328185328,
      targetCompletion: 2590,
      targetPerfection: 2590,
      conditionEffectsData: {
        neutral: [],
        positive: [
          { kind: 'intensity', multiplier: 0.25 },
          { kind: 'control', multiplier: 0.25 },
        ],
        negative: [
          { kind: 'intensity', multiplier: -0.25 },
          { kind: 'control', multiplier: -0.25 },
        ],
        veryPositive: [
          { kind: 'intensity', multiplier: 0.5 },
          { kind: 'control', multiplier: 0.5 },
        ],
        veryNegative: [
          { kind: 'intensity', multiplier: -0.5 },
          { kind: 'control', multiplier: -0.5 },
        ],
      } as any,
    });

    const state = new CraftingState({
      qi: 266.9,
      stability: 60,
      initialMaxStability: 60,
      completion: 0,
      perfection: 0,
      critChance: 8,
      critMultiplier: 135,
      successChanceBonus: 0,
      poolCostPercentage: 100,
      stabilityCostPercentage: 100,
      toxicity: 0,
      maxToxicity: 160,
      harmony: 0,
      harmonyData: {
        forgeWorks: { heat: 0 },
        recommendedTechniqueTypes: ['fusion'],
      },
      buffs: new Map<string, { name: string; stacks: number }>([
        ['heat', { name: 'Heat', stacks: 0 }],
      ]),
    });

    const result = lookaheadSearch(
      state,
      config,
      2590,
      2590,
      24,
      'neutral',
      ['positive', 'neutral', 'neutral'],
      { timeBudgetMs: FIXED_WORK_CLOCK_MS, maxNodes: 200000, beamWidth: 7 },
    );

    expect(result.recommendation).not.toBeNull();
    expect(result.recommendation?.skill.key).toBe('invasive_fusion');
    expect(result.alternativeSkills[0]?.skill.key).toBe('invasive_refine');
  });

  it('evaluates upgrade-bearing refine effects locally', () => {
    const simpleFusion = createSkill({
      name: 'Simple Fusion',
      key: 'simple_fusion',
      type: 'fusion',
      qiCost: 0,
      stabilityCost: 10,
      baseCompletionGain: 1,
      scalesWithIntensity: true,
    });
    const upgradedRefine = createSkill({
      name: 'Upgraded Refine',
      key: 'upgraded_refine',
      type: 'refine',
      qiCost: 18,
      stabilityCost: 10,
      effects: [
        {
          kind: 'perfection',
          amount: {
            value: 1,
            stat: 'control',
            upgradeKey: 'perfection',
          },
        },
      ] as any,
    });
    const config = createForgeConfig([simpleFusion, upgradedRefine]);

    const state = new CraftingState({
      qi: 400,
      stability: 60,
      initialMaxStability: 60,
      completion: 50,
      perfection: 0,
      harmony: 0,
      harmonyData: {
        forgeWorks: { heat: 0 },
        recommendedTechniqueTypes: ['fusion'],
      },
    });

    const result = lookaheadSearch(
      state,
      config,
      100,
      100,
      6,
      'neutral',
      ['neutral', 'neutral', 'neutral'],
      { timeBudgetMs: FIXED_WORK_CLOCK_MS, maxNodes: 200000, beamWidth: 8 },
    );

    expect(result.recommendation).not.toBeNull();
    expect(result.recommendation?.skill.key).toBe('simple_fusion');
    expect(result.recommendation?.immediateGains.perfection).toBe(0);
  });

  it('evaluates non-upgrade refine side effects locally at zero heat', () => {
    const simpleFusion = createSkill({
      name: 'Simple Fusion',
      key: 'simple_fusion',
      type: 'fusion',
      qiCost: 0,
      stabilityCost: 10,
      baseCompletionGain: 1,
      scalesWithIntensity: true,
    });
    const vulnerableRefine = createSkill({
      name: 'Vulnerable Refine',
      key: 'vulnerable_refine',
      type: 'refine',
      qiCost: 18,
      stabilityCost: 10,
      effects: [
        {
          kind: 'perfection',
          amount: {
            value: 1,
            stat: 'control',
            upgradeKey: 'perfection',
          },
        },
        {
          kind: 'perfection',
          condition: {
            kind: 'chance',
            percentage: 10,
          },
          amount: {
            value: 0.8,
            stat: 'control',
          },
        },
      ] as any,
    });
    const config = createForgeConfig([simpleFusion, vulnerableRefine]);

    const state = new CraftingState({
      qi: 400,
      stability: 60,
      initialMaxStability: 60,
      completion: 50,
      perfection: 0,
      harmony: 0,
      harmonyData: {
        forgeWorks: { heat: 0 },
        recommendedTechniqueTypes: ['fusion'],
      },
    });

    const result = lookaheadSearch(
      state,
      config,
      100,
      100,
      6,
      'neutral',
      ['neutral', 'neutral', 'neutral'],
      { timeBudgetMs: FIXED_WORK_CLOCK_MS, maxNodes: 200000, beamWidth: 8 },
    );

    expect(result.recommendation).not.toBeNull();
    expect(result.recommendation?.skill.key).toBe('simple_fusion');
    expect(
      result.alternativeSkills.find(
        (rec) => rec.skill.key === 'vulnerable_refine',
      )?.immediateGains.perfection,
    ).toBe(0);
  });

  it('does not flatten late forge overcraft branches into a heat-overshooting fusion tie', () => {
    const fixture = loadOptimizerReplaySnapshot(
      'skyfall-bow-heat-regression.snapshot.json',
    );
    const replayed = replayOptimizerSnapshot({
      ...fixture,
      input: {
        ...fixture.input,
        searchConfig: withFixedWork(fixture.input.searchConfig, 600),
      },
    });
    const { state, config, currentCondition, targetCompletion } =
      getReplaySearchInput(fixture);
    const { result } = replayed;

    const allRecommendations = [
      result.recommendation,
      ...result.alternativeSkills,
    ].filter(
      (
        recommendation,
      ): recommendation is NonNullable<typeof result.recommendation> =>
        Boolean(recommendation),
    );
    const explosiveFusionRecommendation = allRecommendations.find(
      (recommendation) => recommendation.skill.key === 'explosive_fusion',
    );

    expect(result.recommendation).not.toBeNull();
    expect(fixture.output?.recommendation?.skill?.key).toBe('explosive_fusion');
    expect(state.harmonyData?.forgeWorks?.heat).toBe(6);
    expect(state.harmonyData?.recommendedTechniqueTypes).toEqual([
      'refine',
      'support',
      'stabilize',
    ]);
    expect(result.recommendation?.skill.type).not.toBe('fusion');
    expect(explosiveFusionRecommendation).toBeDefined();
    expect(result.recommendation!.score).toBeGreaterThan(
      explosiveFusionRecommendation!.score,
    );

    const nextState = applySkill(
      state,
      result.recommendation!.skill,
      config,
      getConditionEffectsForConfig(config, currentCondition),
      targetCompletion,
      currentCondition,
    );

    expect(nextState).not.toBeNull();
    expect(nextState?.harmonyData?.forgeWorks?.heat).toBeLessThanOrEqual(6);
  });
});

describe('alchemical replay after the refine charge', () => {
  it('does not spend more stability recovery than the headroom after the alchemical combo', () => {
    const snapshot = loadOptimizerReplaySnapshot(
      'user-report-live-workshop-step-2.snapshot.json',
    );
    const input = getReplaySearchInput(snapshot);
    const stableSearchConfig = {
      ...input.searchConfig,
      timeBudgetMs: FIXED_WORK_CLOCK_MS,
      maxNodes: 600,
    };
    const result = findBestSkill(
      input.state,
      input.config,
      input.targetCompletion,
      input.targetPerfection,
      false,
      input.lookaheadDepth,
      input.currentCondition,
      input.forecastConditions as any,
      stableSearchConfig,
    );

    expect(result.recommendation).not.toBeNull();
    // Regression lock: after the valid alchemical combo, never stabilize past
    // the cap (21 headroom here; Forceful Stabilize's +40 would waste half).
    // Desperate Stabilize nets +20 and is what depths 5-7 all converge on.
    const pick = result.recommendation!.skill;
    if (pick.type === 'stabilize') {
      const headroom = input.state.initialMaxStability - input.state.stability;
      expect(pick.stabilityGain - pick.stabilityCost).toBeLessThanOrEqual(
        headroom,
      );
    }
  });
});
