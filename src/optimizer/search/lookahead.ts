import {
  SkillDefinition,
  OptimizerConfig,
  getBuffDiscordantConditions,
  isTerminalState,
  getConditionEffectsForConfig,
  calculateActionSurvivabilityFloor,
  getAvailableSkills,
  applySkill,
  getBlockedSkillReasons,
  techniqueDisplayName,
} from '../skills';

import { CraftingState } from '../state';
import { setCritConversion } from '../gameTypes';

import type {
  CraftingConditionType,
  SearchConfig,
  SearchResult,
  SearchMoveCandidate,
  ActionSurvivabilityFloor,
  TranspositionCache,
  TranspositionCacheEntry,
  SkillRecommendation,
  UnsafeCandidateClassification,
} from './types';

import {
  withOutcomeProjection,
  calculateRecommendationGains,
  generateReasoning,
  populateSetupHints,
  buildOutcomeProjection,
} from './presentation';

import { DEFAULT_SEARCH_CONFIG, getAdaptiveBeamWidth } from './config';

import {
  normalizeConditionType,
  normalizeForecastConditionQueue,
  VISIBLE_CONDITION_QUEUE_LENGTH,
  getConditionTransitionsWithProvider,
  hasConditionTransitionProvider,
} from './conditions';

import {
  buildScoringContext,
  estimateWeightedProgressPerTurn,
  estimateTurnsRemainingFromContext,
} from './scoringContext';

import {
  deriveBandGoals,
  goalsMet,
  calculateImmediateProgressTowardGoals,
  calculateFinishSuccessChance,
} from './goals';

import {
  computeScoreTieWindow,
  compareTieBreakMetrics,
  rankRecommendations,
  createRecommendationTieMetrics,
  promoteBestFinisher,
} from './ranking';

import { willAutoFinish } from '../outcome';
import { countUpkeepMisses } from '../playRules';

import {
  scoreFinishedOutcome,
  scoreState,
  getGoalPriorityWeights,
  SCORING,
} from './scoring';

/** Share of the time and node budget held back for playing moves to the end. */
const FINISH_PROBE_SHARE = 0.4;
const FINISH_PROBE_FIRST_WIDTH = 1;
const FINISH_PROBE_MAX_WIDTH = 16;
/** Worth of a full pool of Qi or Stability, as a share of the best gain so far. */
const FINISH_PROBE_RESOURCE_SHARE = 0.3;
/** Bounds crafts that can sustain themselves; reported crafts end by 60. */
const FINISH_PROBE_MAX_TURNS = 80;

import {
  hasFatalTechniqueFailure,
  shouldUseSurvivabilityFloorForContinuation,
  applySurvivabilityFloorToState,
  weightContinuationBySurvival,
  conditionContinuationOnSurvival,
  hasGuaranteedSafeStabilizeAction,
  shouldDeprioritizeAgainstGuaranteedSafeStabilize,
  orderRecommendationsBySafety,
  classifyTerminalState,
} from './safety';

import { getNormalizedCacheKey } from './cacheKey';
import { hasResourceCondition } from './resourceConditions';

import { estimateGoalUnlockOrderingBonus } from './unlocks';

/** Bounds the memory held by remembered expansions; later nodes re-simulate. */
const MAX_EXPANSIONS = 20_000;

function actionConsumesTurn(skill: SkillDefinition): boolean {
  if (skill.consumesTurn !== undefined) {
    return skill.consumesTurn;
  }
  return skill.actionKind !== 'item';
}

/**
 * Lookahead search with memoization and performance optimizations.
 * Searches N moves ahead to find the best first move.
 *
 * Performance features:
 * - Beam search to limit branches at each level
 * - Time budget to prevent UI freezes
 * - Progress bucketing for better cache hits with large numbers
 *
 * @param state - Current crafting state
 * @param config - Optimizer config with skills and character stats
 * @param targetCompletion - Target completion value
 * @param targetPerfection - Target perfection value
 * @param depth - How many moves to look ahead
 * @param currentConditionType - Current condition type for skill filtering
 * @param forecastedConditionTypes - Array of upcoming condition types for skill filtering
 * @param searchConfig - Optional search configuration for performance tuning
 */
export interface LookaheadSearchSession {
  /** Advance one iterative-deepening pass. Returns true if more passes remain. */
  step: () => boolean;
  /** Finalize and return the SearchResult (with outcomeProjection). */
  finalize: () => SearchResult;
}

export function createLookaheadSearchSession(
  state: CraftingState,
  config: OptimizerConfig,
  targetCompletion: number = 0,
  targetPerfection: number = 0,
  depth: number = 3,
  currentConditionType?: CraftingConditionType,
  forecastedConditionTypes: CraftingConditionType[] = [],
  searchConfig: Partial<SearchConfig> = {},
): LookaheadSearchSession {
  const internal = createInternalLookaheadSession(
    state,
    config,
    targetCompletion,
    targetPerfection,
    depth,
    currentConditionType,
    forecastedConditionTypes,
    searchConfig,
  );
  return {
    step: internal.step,
    finalize: () =>
      withOutcomeProjection(
        internal.finalize(),
        state,
        config,
        targetCompletion,
        targetPerfection,
      ),
  };
}

export function lookaheadSearch(
  state: CraftingState,
  config: OptimizerConfig,
  targetCompletion: number = 0,
  targetPerfection: number = 0,
  depth: number = 3,
  currentConditionType?: CraftingConditionType,
  forecastedConditionTypes: CraftingConditionType[] = [],
  searchConfig: Partial<SearchConfig> = {},
): SearchResult {
  const session = createLookaheadSearchSession(
    state,
    config,
    targetCompletion,
    targetPerfection,
    depth,
    currentConditionType,
    forecastedConditionTypes,
    searchConfig,
  );
  while (session.step()) {
    // Synchronous execution drains all iterative-deepening passes in place.
  }
  return session.finalize();
}

function createInternalLookaheadSession(
  state: CraftingState,
  config: OptimizerConfig,
  targetCompletion: number,
  targetPerfection: number,
  depth: number,
  currentConditionType: CraftingConditionType | undefined,
  forecastedConditionTypes: CraftingConditionType[],
  searchConfig: Partial<SearchConfig>,
): { step: () => boolean; finalize: () => SearchResult } {
  setCritConversion(config.critConversion);
  // Merge with default search config
  const cfg: SearchConfig = { ...DEFAULT_SEARCH_CONFIG, ...searchConfig };
  // Stock Uncontrollable Flames is equipment-granted and permanent for the
  // craft, so snapshot discordance once from root buffs. Dynamic custom buff
  // grants/removals are a documented gap (MECHANICS_PARITY, Dynamic discordance).
  if (cfg.conditionDiscordance === undefined) {
    cfg.conditionDiscordance = getBuffDiscordantConditions(state.buffs);
  }
  const normalizedCurrentCondition =
    normalizeConditionType(currentConditionType);
  const initialConditionQueue = normalizeForecastConditionQueue(
    normalizedCurrentCondition,
    forecastedConditionTypes,
    state.harmony,
    VISIBLE_CONDITION_QUEUE_LENGTH,
    cfg.conditionDiscordance,
  );

  // Search metrics for performance monitoring
  const metrics: NonNullable<SearchResult['searchMetrics']> = {
    nodesExplored: 0,
    cacheHits: 0,
    timeTakenMs: 0,
    depthReached: 0,
  };
  const startTime = Date.now();

  // Extract settings from config
  const isSublime = config.isSublimeCraft || false;
  // targetMultiplier retained for diagnostics/compat; goals use band thresholds.
  const targetMult = config.targetMultiplier || 2.0;
  const isTraining = config.trainingMode || false;
  const scoringCtx = buildScoringContext(
    config,
    state,
    normalizedCurrentCondition,
  );
  const bandGoals = deriveBandGoals(
    targetCompletion,
    targetPerfection,
    isSublime,
    config.maxCompletion,
    config.maxPerfection,
    cfg.perfectionBandGoal,
    cfg.completionBandCeiling,
  );
  const {
    effectiveCompGoal,
    effectivePerfGoal,
    bands: outcomeBands,
  } = bandGoals;
  const modeCompGoal = effectiveCompGoal;
  const modePerfGoal = effectivePerfGoal;
  const totalTargetMagnitudeForOrdering = Math.max(
    1,
    effectiveCompGoal + effectivePerfGoal,
  );
  const scoreTieWindow = computeScoreTieWindow(totalTargetMagnitudeForOrdering);
  const stateWillAutoFinish = (candidate: CraftingState): boolean =>
    willAutoFinish(candidate, outcomeBands);
  const targetsMetForCurrentMode = (candidate: CraftingState): boolean =>
    goalsMet(candidate, modeCompGoal, modePerfGoal);
  const compareMoveCandidatesForTie = (
    a: SearchMoveCandidate,
    b: SearchMoveCandidate,
    currentState: CraftingState,
  ): number => {
    return compareTieBreakMetrics(
      {
        immediateProgress: a.immediateProgress,
        isStabilize: a.skill.type === 'stabilize',
        requiresProbabilisticSurvival: a.requiresProbabilisticSurvival,
        qiSpent: Math.max(0, currentState.qi - a.nextState.qi),
        skillKey: a.skill.key,
      },
      {
        immediateProgress: b.immediateProgress,
        isStabilize: b.skill.type === 'stabilize',
        requiresProbabilisticSurvival: b.requiresProbabilisticSurvival,
        qiSpent: Math.max(0, currentState.qi - b.nextState.qi),
        skillKey: b.skill.key,
      },
    );
  };
  const scoreStateWithTerminalPenalty = (
    candidate: CraftingState,
    conditionAtDepth: CraftingConditionType,
    knownBlocked?: boolean,
  ): number => {
    // Blocked bars are final even though the game has not resolved the craft.
    // Playable goal-met nodes retain live continuation value.
    if (
      stateWillAutoFinish(candidate) ||
      (knownBlocked ?? isTerminalState(candidate, config, conditionAtDepth))
    ) {
      return scoreFinishedOutcome(
        candidate,
        targetCompletion,
        targetPerfection,
        isSublime,
        targetMult,
        config.maxCompletion,
        config.maxPerfection,
        scoringCtx,
        cfg.goalPriorityBias,
        cfg.overcraftAmbition,
        cfg.perfectionBandGoal,
        cfg.completionBandCeiling,
        bandGoals,
      );
    }

    let baseScore = scoreState(
      candidate,
      targetCompletion,
      targetPerfection,
      isSublime,
      targetMult,
      isTraining,
      config.maxCompletion,
      config.maxPerfection,
      scoringCtx,
      cfg.goalPriorityBias,
      cfg.overcraftAmbition,
      cfg.perfectionBandGoal,
      cfg.completionBandCeiling,
      bandGoals,
    );
    const remainingCompletion = Math.max(
      0,
      modeCompGoal - candidate.completion,
    );
    const remainingPerfection = Math.max(
      0,
      modePerfGoal - candidate.perfection,
    );
    const totalRemaining = remainingCompletion + remainingPerfection;
    if (totalRemaining > 0) {
      const compNeedShare = remainingCompletion / totalRemaining;
      const perfNeedShare = remainingPerfection / totalRemaining;
      const { completionWeight, perfectionWeight } = getGoalPriorityWeights(
        compNeedShare,
        perfNeedShare,
        modeCompGoal,
        modePerfGoal,
        cfg.goalPriorityBias,
      );
      const totalPriorityWeight = completionWeight + perfectionWeight;
      const completionPriorityShare =
        totalPriorityWeight > 0 ? completionWeight / totalPriorityWeight : 0.5;
      const perfectionPriorityShare =
        totalPriorityWeight > 0 ? perfectionWeight / totalPriorityWeight : 0.5;
      const conditionEffects = getConditionEffectsForConfig(
        config,
        conditionAtDepth,
      );
      let intensityScale = 1;
      let controlScale = 1;
      for (const effect of conditionEffects) {
        if (effect.kind === 'intensity' && effect.multiplier !== undefined) {
          intensityScale += effect.multiplier;
        }
        if (effect.kind === 'control' && effect.multiplier !== undefined) {
          controlScale += effect.multiplier;
        }
      }
      const conditionedPotential =
        completionPriorityShare * intensityScale +
        perfectionPriorityShare * controlScale;
      const neutralPotential =
        completionPriorityShare + perfectionPriorityShare;
      const conditionWeightedProgress = estimateWeightedProgressPerTurn(
        completionPriorityShare,
        perfectionPriorityShare,
        scoringCtx,
      );
      baseScore +=
        (conditionedPotential - neutralPotential) * conditionWeightedProgress;
    }
    return baseScore;
  };
  const upkeepBuffKeys = config.playRules?.upkeepBuffKeys ?? [];
  const upkeepMissCost =
    totalTargetMagnitudeForOrdering * SCORING.UPKEEP_MISS_WEIGHT;
  const scoreFloorEnd = (floorState: CraftingState): number =>
    scoreStateWithTerminalPenalty(floorState, normalizedCurrentCondition, true);
  const scoreCandidateContinuation = (
    candidate: Pick<
      SearchMoveCandidate,
      | 'nextState'
      | 'survivabilityFloor'
      | 'requiresProbabilisticSurvival'
      | 'upkeepMisses'
    >,
    continuationScore: number,
  ): number =>
    weightContinuationBySurvival(
      continuationScore,
      candidate.nextState,
      candidate.survivabilityFloor,
      candidate.requiresProbabilisticSurvival,
      stateWillAutoFinish(candidate.nextState),
      scoreFloorEnd,
    ) -
    (candidate.upkeepMisses ?? 0) * upkeepMissCost;
  const buildSearchStateForContinuation = (
    currentState: CraftingState,
    skill: SkillDefinition,
    displayState: CraftingState,
    conditionEffectsAtDepth: ReturnType<typeof getConditionEffectsForConfig>,
    currentConditionAtDepth: CraftingConditionType,
    hasGuaranteedSafeStabilize: boolean,
    minimumGuaranteedContinuationStability: number = 0,
  ): {
    searchState: CraftingState;
    presentationState: CraftingState;
    survivabilityFloor: ActionSurvivabilityFloor;
    requiresProbabilisticSurvival: boolean;
    fatalTechniqueFailure: boolean;
  } => {
    const goalsMetAfterAction = targetsMetForCurrentMode(displayState);
    const baseSuccessSecuredAfterAction = goalsMet(
      displayState,
      targetCompletion,
      targetPerfection,
    );
    const survivabilityFloor = calculateActionSurvivabilityFloor(
      currentState,
      skill,
      config,
      conditionEffectsAtDepth,
      currentConditionAtDepth,
      displayState,
    );
    const floorStability =
      survivabilityFloor?.stability ?? displayState.stability;
    const fatalTechniqueFailure = hasFatalTechniqueFailure(
      currentState,
      skill,
      config,
      conditionEffectsAtDepth,
      currentConditionAtDepth,
      targetCompletion,
      targetPerfection,
      displayState,
    );
    const requiresProbabilisticSurvival =
      fatalTechniqueFailure ||
      shouldUseSurvivabilityFloorForContinuation({
        currentStability: currentState.stability,
        displayStability: displayState.stability,
        floorStability,
        goalsMetAfterAction,
        baseSuccessSecuredAfterAction,
        hasGuaranteedSafeStabilize,
        minimumGuaranteedContinuationStability,
      });

    const presentationState = requiresProbabilisticSurvival
      ? applySurvivabilityFloorToState(displayState, survivabilityFloor)
      : displayState;
    return {
      presentationState,
      searchState: conditionContinuationOnSurvival(
        presentationState,
        survivabilityFloor,
        requiresProbabilisticSurvival,
        stateWillAutoFinish(displayState),
      ),
      survivabilityFloor,
      requiresProbabilisticSurvival,
      fatalTechniqueFailure,
    };
  };
  const getGuaranteedSafeStabilizeContext = (
    currentState: CraftingState,
    availableSkills: SkillDefinition[],
    conditionEffectsAtDepth: ReturnType<typeof getConditionEffectsForConfig>,
    currentConditionAtDepth: CraftingConditionType,
    enabled: boolean,
  ): {
    hasGuaranteedSafeStabilize: boolean;
    minimumGuaranteedContinuationStability: number;
  } => {
    const gateThreshold = Math.max(
      SCORING.NEAR_DEATH_STABILITY,
      Math.ceil(scoringCtx.avgStabilityCostPerTurn),
    );
    if (
      !enabled ||
      currentState.stability > gateThreshold ||
      (currentState !== state &&
        isSublime &&
        goalsMet(currentState, targetCompletion, targetPerfection))
    ) {
      return {
        hasGuaranteedSafeStabilize: false,
        minimumGuaranteedContinuationStability: 0,
      };
    }

    const hasGuaranteedSafeStabilize = hasGuaranteedSafeStabilizeAction(
      currentState,
      availableSkills,
      config,
      conditionEffectsAtDepth,
      currentConditionAtDepth,
    );

    return {
      hasGuaranteedSafeStabilize,
      minimumGuaranteedContinuationStability: hasGuaranteedSafeStabilize
        ? Math.max(1, scoringCtx.avgStabilityCostPerTurn)
        : 0,
    };
  };
  // The working table is always per call. A caller-supplied cross-step table
  // acts as a second level underneath it: it only ever holds completed-pass
  // content merged in at the end of earlier searches (see the merge after the
  // deepening loop), so probing it can never read this call's partial
  // frontier — the same discipline the acceptedCache snapshot enforces within
  // one call.
  const crossStepTable = cfg.transpositionCache;
  let cache: TranspositionCache = new Map();
  let acceptedCache: TranspositionCache = new Map();
  // Iterative deepening revisits the same state objects on every pass. Keeping
  // their simulated moves makes a deeper pass pay only for its new frontier.
  const expansions = new WeakMap<
    CraftingState,
    Map<string, { candidates: SearchMoveCandidate[]; complete: boolean }>
  >();
  let expansionCount = 0;

  // Probe the cross-step table for a completed-pass entry from an earlier
  // step of this craft scope. Used for budget-truncated frontier fallbacks
  // and principal-variation move hints, never as a substitute for a
  // completed pass at the requested depth. Note the cache key carries the
  // realized condition-queue context (including stochastic tail draws), so
  // cross-call equality is exact for unchanged-state redispatches and
  // coincident contexts, and structurally rare for step-advanced states —
  // relaxing that would mix scoring contexts that genuinely differ.
  const probeCrossStepEntry = (
    candidate: CraftingState,
    conditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
    maxRemainingDepth: number,
  ): TranspositionCacheEntry | undefined => {
    if (!crossStepTable) {
      return undefined;
    }
    for (let probeDepth = maxRemainingDepth; probeDepth >= 1; probeDepth--) {
      const probeEntry = crossStepTable.get(
        getNormalizedCacheKey(
          candidate,
          effectiveCompGoal,
          effectivePerfGoal,
          probeDepth,
          conditionAtDepth,
          nextConditionQueueAtDepth,
          cfg.progressBucketSize,
        ),
      );
      if (probeEntry) {
        metrics.crossStepHits = (metrics.crossStepHits ?? 0) + 1;
        return probeEntry;
      }
    }
    return undefined;
  };

  const getDeepestCachedEntry = (
    cacheToProbe: TranspositionCache,
    candidate: CraftingState,
    conditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
    maxRemainingDepth: number,
  ): TranspositionCacheEntry | undefined => {
    for (let probeDepth = maxRemainingDepth; probeDepth >= 1; probeDepth--) {
      const probeCacheKey = getNormalizedCacheKey(
        candidate,
        effectiveCompGoal,
        effectivePerfGoal,
        probeDepth,
        conditionAtDepth,
        nextConditionQueueAtDepth,
        cfg.progressBucketSize,
      );
      const probeEntry = cacheToProbe.get(probeCacheKey);
      if (probeEntry) {
        return probeEntry;
      }
    }
    return undefined;
  };

  const getCachedBestMoveKey = (
    cacheToProbe: TranspositionCache,
    candidate: CraftingState,
    conditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
    maxRemainingDepth: number,
  ): string | null =>
    getDeepestCachedEntry(
      cacheToProbe,
      candidate,
      conditionAtDepth,
      nextConditionQueueAtDepth,
      maxRemainingDepth,
    )?.bestMove || null;

  const scoreStateFromBestAvailableFrontier = (
    candidate: CraftingState,
    conditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
    remainingDepth: number,
  ): number => {
    const accepted = getDeepestCachedEntry(
      acceptedCache,
      candidate,
      conditionAtDepth,
      nextConditionQueueAtDepth,
      Math.max(0, remainingDepth - 1),
    )?.score;
    // A budget-truncated node wants the most informed answer available.
    // Prefer this call's accepted frontier; when it has nothing, entries from
    // earlier steps of this craft scope qualify even at deeper remaining
    // depths, since a deeper completed pass knows strictly more about the
    // same state.
    if (typeof accepted === 'number' && Number.isFinite(accepted)) {
      return accepted;
    }
    const crossStep = probeCrossStepEntry(
      candidate,
      conditionAtDepth,
      nextConditionQueueAtDepth,
      depth,
    )?.score;
    return typeof crossStep === 'number' && Number.isFinite(crossStep)
      ? crossStep
      : scoreStateWithTerminalPenalty(candidate, conditionAtDepth);
  };

  function estimatePostMoveStateScore(
    newState: CraftingState,
    skill: SkillDefinition,
    conditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
  ): number {
    if (!actionConsumesTurn(skill)) {
      return scoreStateWithTerminalPenalty(newState, conditionAtDepth);
    }

    // The local transition takes queue[0] with certainty; a provider may
    // override it, so use the full transition path when one is installed.
    if (
      !hasConditionTransitionProvider() &&
      nextConditionQueueAtDepth.length > 0
    ) {
      return scoreStateWithTerminalPenalty(
        newState,
        normalizeConditionType(nextConditionQueueAtDepth[0]),
      );
    }

    const transitions = getConditionTransitionsWithProvider(
      conditionAtDepth,
      nextConditionQueueAtDepth,
      newState.conditionGenerationHarmony ?? newState.harmony,
      cfg,
      0,
    );
    if (transitions.length === 0) {
      return scoreStateWithTerminalPenalty(newState, conditionAtDepth);
    }

    let expectedScore = 0;
    for (const transition of transitions) {
      expectedScore +=
        transition.probability *
        scoreStateWithTerminalPenalty(newState, transition.nextCondition);
    }
    return expectedScore;
  }

  function buildOrderedMoveCandidates(
    currentState: CraftingState,
    remainingDepth: number,
    currentConditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
    conditionEffectsAtDepth: ReturnType<typeof getConditionEffectsForConfig>,
    // Interior nodes descend only into the beam and accept a trimmed list.
    beamOnly = false,
  ): SearchMoveCandidate[] {
    const cachedBestMoveKey =
      getCachedBestMoveKey(
        acceptedCache,
        currentState,
        currentConditionAtDepth,
        nextConditionQueueAtDepth,
        Math.max(0, remainingDepth - 1),
      ) ??
      probeCrossStepEntry(
        currentState,
        currentConditionAtDepth,
        nextConditionQueueAtDepth,
        Math.max(0, remainingDepth - 1),
      )?.bestMove ??
      null;
    // Ordering prices the condition the move leads into, never the rest of the
    // queue. Depth is absent on purpose: it is what lets a pass reuse the last.
    const expansionKey = `${currentConditionAtDepth}|${hasConditionTransitionProvider() ? nextConditionQueueAtDepth.join('|') : (nextConditionQueueAtDepth[0] ?? '-')}`;
    const known = expansions.get(currentState)?.get(expansionKey);
    if (
      known &&
      (known.complete ||
        (beamOnly &&
          (!cachedBestMoveKey ||
            known.candidates.some(
              ({ skill }) => skill.key === cachedBestMoveKey,
            ))))
    ) {
      return promoteCandidate(known.candidates, cachedBestMoveKey);
    }

    const availableSkills = getAvailableSkills(
      currentState,
      config,
      currentConditionAtDepth,
    );
    const {
      hasGuaranteedSafeStabilize,
      minimumGuaranteedContinuationStability,
    } = getGuaranteedSafeStabilizeContext(
      currentState,
      availableSkills,
      conditionEffectsAtDepth,
      currentConditionAtDepth,
      true,
    );
    const candidates: SearchMoveCandidate[] = [];

    for (const skill of availableSkills) {
      const nextState = applySkill(
        currentState,
        skill,
        config,
        conditionEffectsAtDepth,
        targetCompletion,
        currentConditionAtDepth,
        0,
        { skipCanApplyCheck: true },
      );
      if (nextState === null) {
        continue;
      }
      const {
        searchState,
        survivabilityFloor,
        requiresProbabilisticSurvival,
        fatalTechniqueFailure,
      } = buildSearchStateForContinuation(
        currentState,
        skill,
        nextState,
        conditionEffectsAtDepth,
        currentConditionAtDepth,
        hasGuaranteedSafeStabilize,
        minimumGuaranteedContinuationStability,
      );
      const floorStability =
        survivabilityFloor?.stability ?? nextState.stability;
      const baseSuccessSecuredAfterAction = goalsMet(
        nextState,
        targetCompletion,
        targetPerfection,
      );
      const unsafeWithGuaranteedSafeAlternative =
        fatalTechniqueFailure ||
        shouldDeprioritizeAgainstGuaranteedSafeStabilize({
          currentStability: currentState.stability,
          displayStability: nextState.stability,
          floorStability,
          goalsMetAfterAction: targetsMetForCurrentMode(nextState),
          baseSuccessSecuredAfterAction,
          hasGuaranteedSafeStabilize,
          minimumGuaranteedContinuationStability,
        });

      const immediateProgress = calculateImmediateProgressTowardGoals(
        currentState,
        nextState,
        modeCompGoal,
        modePerfGoal,
        targetCompletion,
        targetPerfection,
      );

      const postMoveScore = scoreCandidateContinuation(
        { nextState, survivabilityFloor, requiresProbabilisticSurvival },
        estimatePostMoveStateScore(
          searchState,
          skill,
          currentConditionAtDepth,
          nextConditionQueueAtDepth,
        ),
      );
      // Ordering-only unlock bonus — must not flow into scored values.
      const unlockOrderingBonus = estimateGoalUnlockOrderingBonus(
        currentState,
        nextState,
        config,
        config.skills,
        totalTargetMagnitudeForOrdering,
      );
      candidates.push({
        skill,
        nextState,
        searchState,
        survivabilityFloor,
        orderingScore: postMoveScore + unlockOrderingBonus,
        immediateProgress,
        requiresProbabilisticSurvival,
        unsafeWithGuaranteedSafeAlternative,
        fatalTechniqueFailure,
      });
    }

    if (upkeepBuffKeys.length > 0) {
      const misses = countUpkeepMisses(
        candidates.map(({ nextState }) => nextState),
        upkeepBuffKeys,
      );
      candidates.forEach((candidate, index) => {
        // A move that resolves the craft owes nothing to the next turn.
        if (stateWillAutoFinish(candidate.nextState)) return;
        candidate.upkeepMisses = misses[index];
        candidate.orderingScore -= misses[index] * upkeepMissCost;
      });
    }

    candidates.sort((a, b) => {
      const scoreDiff = b.orderingScore - a.orderingScore;
      if (Math.abs(scoreDiff) > scoreTieWindow) {
        return scoreDiff;
      }
      return compareMoveCandidatesForTie(b, a, currentState);
    });

    if (expansionCount < MAX_EXPANSIONS) {
      const keep = beamOnly ? Math.max(3, cfg.beamWidth) : Infinity;
      let byCondition = expansions.get(currentState);
      if (!byCondition) expansions.set(currentState, (byCondition = new Map()));
      byCondition.set(expansionKey, {
        candidates: candidates.slice(0, keep),
        complete: candidates.length <= keep,
      });
      expansionCount++;
    }

    return promoteCandidate(candidates, cachedBestMoveKey);
  }

  /**
   * Promote only previously accepted principal-variation moves. Using the live
   * in-progress cache here can let a partially explored sibling branch steer
   * beam truncation for the current frontier. The cross-step table qualifies
   * the same way: it only holds completed passes from earlier steps.
   */
  function promoteCandidate(
    candidates: SearchMoveCandidate[],
    key: string | null,
  ): SearchMoveCandidate[] {
    const index = key
      ? candidates.findIndex(({ skill }) => skill.key === key)
      : -1;
    if (index <= 0) return candidates;
    return [
      candidates[index],
      ...candidates.slice(0, index),
      ...candidates.slice(index + 1),
    ];
  }

  if (stateWillAutoFinish(state)) {
    const result: SearchResult = {
      status: 'autoResolved',
      recommendation: null,
      alternativeSkills: [],
      isTerminal: true,
      targetsMet: targetsMetForCurrentMode(state),
      searchMetrics: metrics,
    };
    return { step: () => false, finalize: () => result };
  }

  // Check if terminal state (use current condition type for filtering)
  if (isTerminalState(state, config, normalizedCurrentCondition)) {
    const result: SearchResult = {
      status: 'blocked',
      recommendation: null,
      alternativeSkills: [],
      isTerminal: true,
      targetsMet: targetsMetForCurrentMode(state),
      blockedReasons: getBlockedSkillReasons(
        state,
        config,
        normalizedCurrentCondition,
      ),
      searchMetrics: metrics,
    };
    return { step: () => false, finalize: () => result };
  }

  // Flag to signal early termination due to time/node budget
  let shouldTerminate = false;
  // One of several workers may hold a single move; its finish still counts.
  const reservesFinishProbe =
    cfg.finishProbeRoots > 1 &&
    cfg.useIterativeDeepening &&
    depth > 1 &&
    (!!cfg.rootSkillKeys?.length ||
      getAvailableSkills(state, config, normalizedCurrentCondition).length > 1);
  const deepeningShare = reservesFinishProbe ? 1 - FINISH_PROBE_SHARE : 1;
  const deepeningTimeMs = cfg.timeBudgetMs * deepeningShare;
  const deepeningNodes = Math.ceil(cfg.maxNodes * deepeningShare);

  /**
   * Check if we should terminate search early due to budget constraints
   */
  function checkBudget(): boolean {
    if (shouldTerminate) return true;

    if (cfg.shouldAbort?.()) {
      shouldTerminate = true;
      return true;
    }

    // Check time budget
    if (Date.now() - startTime > deepeningTimeMs) {
      shouldTerminate = true;
      return true;
    }

    // Check node budget
    if (metrics.nodesExplored >= deepeningNodes) {
      shouldTerminate = true;
      return true;
    }

    return false;
  }

  /**
   * Count only cache-miss expansions against the node budget.
   * Cache hits are already solved subproblems and should not consume the same
   * budget as exploring a new frontier node.
   */
  function consumeNodeBudget(): boolean {
    if (metrics.nodesExplored >= deepeningNodes) {
      shouldTerminate = true;
      return false;
    }

    metrics.nodesExplored++;
    return true;
  }

  /**
   * Recursive single-player search function
   * Uses forecasted conditions at each depth level for more accurate simulation
   *
   * @param currentState - Current state to evaluate
   * @param remainingDepth - Remaining search depth
   * @param depthIndex - Current depth index for condition lookups
   */
  function search(
    currentState: CraftingState,
    remainingDepth: number,
    depthIndex: number,
    currentConditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
  ): number {
    // Check budget constraints
    if (checkBudget()) {
      return scoreStateFromBestAvailableFrontier(
        currentState,
        currentConditionAtDepth,
        nextConditionQueueAtDepth,
        remainingDepth,
      );
    }

    // Auto-finish horizon: craft ends here — finished scorer, no further search.
    if (stateWillAutoFinish(currentState)) {
      return scoreFinishedOutcome(
        currentState,
        targetCompletion,
        targetPerfection,
        isSublime,
        targetMult,
        config.maxCompletion,
        config.maxPerfection,
        scoringCtx,
        cfg.goalPriorityBias,
        cfg.overcraftAmbition,
        cfg.perfectionBandGoal,
        cfg.completionBandCeiling,
        bandGoals,
      );
    }

    // Base case: depth exhausted (score live or terminal without pre-checking
    // getAvailableSkills on interior nodes before TT lookup).
    if (remainingDepth === 0) {
      return scoreStateWithTerminalPenalty(
        currentState,
        currentConditionAtDepth,
      );
    }

    // Check cache with normalized key BEFORE expanding or checking terminal availability
    const cacheKey = getNormalizedCacheKey(
      currentState,
      effectiveCompGoal,
      effectivePerfGoal,
      remainingDepth,
      currentConditionAtDepth,
      nextConditionQueueAtDepth,
      cfg.progressBucketSize,
    );
    const localHit = cache.get(cacheKey);
    if (localHit) {
      metrics.cacheHits++;
      return localHit.score;
    }
    // Second level: completed-pass entries from earlier steps of this craft
    // scope (unchanged-state repolls and cross-branch transpositions hit
    // these). Copy through so this call's accepted snapshot carries them.
    const crossStepHit = crossStepTable?.get(cacheKey);
    if (crossStepHit) {
      metrics.cacheHits++;
      metrics.crossStepHits = (metrics.crossStepHits ?? 0) + 1;
      cache.set(cacheKey, crossStepHit);
      return crossStepHit.score;
    }

    // Get condition effects for this depth.
    const conditionEffectsAtDepth = getConditionEffectsForConfig(
      config,
      currentConditionAtDepth,
    );
    const orderedCandidates = buildOrderedMoveCandidates(
      currentState,
      remainingDepth,
      currentConditionAtDepth,
      nextConditionQueueAtDepth,
      conditionEffectsAtDepth,
      true,
    );
    // Terminal leaves are scored without spending node budget.
    if (orderedCandidates.length === 0) {
      return scoreStateWithTerminalPenalty(
        currentState,
        currentConditionAtDepth,
        true,
      );
    }

    if (!consumeNodeBudget()) {
      return scoreStateFromBestAvailableFrontier(
        currentState,
        currentConditionAtDepth,
        nextConditionQueueAtDepth,
        remainingDepth,
      );
    }

    // Apply adaptive beam search: use narrower beam for deep searches
    const effectiveBeamWidth = cfg.useAdaptiveBeamWidth
      ? getAdaptiveBeamWidth(cfg.beamWidth, remainingDepth)
      : cfg.beamWidth;
    const beamCandidates = orderedCandidates.slice(0, effectiveBeamWidth);

    let bestScore = -Infinity;
    let bestCandidate: SearchMoveCandidate | null = null;
    let bestMoveKey = ''; // tracks which skill achieved bestScore

    for (const candidate of beamCandidates) {
      if (shouldTerminate) {
        break;
      }
      const { skill, searchState: newState } = candidate;

      let score = 0;
      if (stateWillAutoFinish(newState)) {
        // Action ends the craft via auto-finish — finished scorer, no recurse.
        score = scoreFinishedOutcome(
          newState,
          targetCompletion,
          targetPerfection,
          isSublime,
          targetMult,
          config.maxCompletion,
          config.maxPerfection,
          scoringCtx,
          cfg.goalPriorityBias,
          cfg.overcraftAmbition,
          cfg.perfectionBandGoal,
          cfg.completionBandCeiling,
          bandGoals,
        );
      } else if (!actionConsumesTurn(skill)) {
        score = search(
          newState,
          remainingDepth,
          depthIndex,
          currentConditionAtDepth,
          nextConditionQueueAtDepth,
        );
      } else {
        const transitions = getConditionTransitionsWithProvider(
          currentConditionAtDepth,
          nextConditionQueueAtDepth,
          newState.conditionGenerationHarmony ?? newState.harmony,
          cfg,
          remainingDepth - 1,
        );
        for (const transition of transitions) {
          const branchScore = search(
            newState,
            remainingDepth - 1,
            depthIndex + 1,
            transition.nextCondition,
            transition.nextQueue,
          );
          score += transition.probability * branchScore;
        }
      }
      score = scoreCandidateContinuation(candidate, score);
      const scoreDelta = score - bestScore;
      const isClearImprovement = scoreDelta > scoreTieWindow;
      const isScoreTie =
        Math.abs(scoreDelta) <= scoreTieWindow && bestCandidate;
      const winsTie =
        isScoreTie &&
        compareMoveCandidatesForTie(candidate, bestCandidate!, currentState) >
          0;

      if (isClearImprovement || winsTie || bestCandidate === null) {
        bestScore = score;
        bestCandidate = candidate;
        bestMoveKey = skill.key;
      }
    }

    if (!Number.isFinite(bestScore)) {
      bestScore = scoreStateWithTerminalPenalty(
        currentState,
        currentConditionAtDepth,
      );
      bestMoveKey = '';
    }

    if (!shouldTerminate) {
      cache.set(cacheKey, { score: bestScore, bestMove: bestMoveKey });
    }
    return bestScore;
  }

  function evaluateFutureScoreAfterSkill(
    newState: CraftingState,
    remainingDepth: number,
    depthIndex: number,
    conditionAtDepth: CraftingConditionType,
    conditionQueueAtDepth: CraftingConditionType[],
    skill: SkillDefinition,
  ): number {
    if (stateWillAutoFinish(newState)) {
      return scoreFinishedOutcome(
        newState,
        targetCompletion,
        targetPerfection,
        isSublime,
        targetMult,
        config.maxCompletion,
        config.maxPerfection,
        scoringCtx,
        cfg.goalPriorityBias,
        cfg.overcraftAmbition,
        cfg.perfectionBandGoal,
        cfg.completionBandCeiling,
        bandGoals,
      );
    }

    if (!actionConsumesTurn(skill)) {
      return search(
        newState,
        remainingDepth,
        depthIndex,
        conditionAtDepth,
        conditionQueueAtDepth,
      );
    }

    const transitions = getConditionTransitionsWithProvider(
      conditionAtDepth,
      conditionQueueAtDepth,
      newState.conditionGenerationHarmony ?? newState.harmony,
      cfg,
      remainingDepth,
    );
    let expectedScore = 0;
    for (const transition of transitions) {
      const branchScore = search(
        newState,
        remainingDepth,
        depthIndex,
        transition.nextCondition,
        transition.nextQueue,
      );
      expectedScore += transition.probability * branchScore;
    }
    return expectedScore;
  }

  function getMostLikelyConditionStateAfterSkill(
    newState: CraftingState,
    conditionAtDepth: CraftingConditionType,
    conditionQueueAtDepth: CraftingConditionType[],
    skill: SkillDefinition,
  ): {
    nextCondition: CraftingConditionType;
    nextQueue: CraftingConditionType[];
  } {
    if (!actionConsumesTurn(skill)) {
      return {
        nextCondition: conditionAtDepth,
        nextQueue: conditionQueueAtDepth,
      };
    }

    const transitions = getConditionTransitionsWithProvider(
      conditionAtDepth,
      conditionQueueAtDepth,
      newState.conditionGenerationHarmony ?? newState.harmony,
      cfg,
    );
    const bestTransition = transitions[0];
    if (!bestTransition) {
      return {
        nextCondition: conditionAtDepth,
        nextQueue: conditionQueueAtDepth,
      };
    }
    return {
      nextCondition: bestTransition.nextCondition,
      nextQueue: bestTransition.nextQueue,
    };
  }

  /**
   * Find the optimal path (rotation) from a given state
   * Returns the sequence of skill names and the final state
   *
   * @param startState - State to start from
   * @param maxDepth - Maximum depth to search
   * @param startDepthIndex - The depth index to start from (for condition lookups)
   *
   * Uses the transposition table's bestMove entries to reconstruct the tree
   * search's actual chosen path.  Falls back to greedy evaluation for any
   * step where the cache does not contain a best-move entry.
   */
  function findOptimalPath(
    startState: CraftingState,
    maxDepth: number,
    startDepthIndex: number = 0,
    startConditionAtDepth: CraftingConditionType = normalizedCurrentCondition,
    startConditionQueueAtDepth: CraftingConditionType[] = initialConditionQueue,
  ): { path: string[]; finalState: CraftingState } {
    const path: string[] = [];
    let currentState = startState;
    let currentDepth = 0;
    let conditionAtDepth = startConditionAtDepth;
    let conditionQueueAtDepth = startConditionQueueAtDepth;

    while (
      currentDepth < maxDepth &&
      !isTerminalState(currentState, config, conditionAtDepth)
    ) {
      if (stateWillAutoFinish(currentState)) {
        break;
      }

      const globalDepth = startDepthIndex + currentDepth;
      const conditionEffectsAtDepth = getConditionEffectsForConfig(
        config,
        conditionAtDepth,
      );
      const skills = getAvailableSkills(currentState, config, conditionAtDepth);
      if (skills.length === 0) break;
      const {
        hasGuaranteedSafeStabilize,
        minimumGuaranteedContinuationStability,
      } = getGuaranteedSafeStabilizeContext(
        currentState,
        skills,
        conditionEffectsAtDepth,
        conditionAtDepth,
        true,
      );

      // Try to use the transposition table's recorded best move.
      // With iterative deepening, the exact remaining depth may not have
      // been searched (budget exhausted mid-iteration).  Probe backwards
      // from the deepest remaining depth to find the best available entry.
      const remainingDepth = maxDepth - currentDepth;
      let chosenSkill: SkillDefinition | null = null;
      let chosenNextState: CraftingState | null = null;

      const cachedBestMove =
        getCachedBestMoveKey(
          acceptedCache,
          currentState,
          conditionAtDepth,
          conditionQueueAtDepth,
          remainingDepth,
        ) ??
        probeCrossStepEntry(
          currentState,
          conditionAtDepth,
          conditionQueueAtDepth,
          remainingDepth,
        )?.bestMove ??
        null;
      if (cachedBestMove) {
        const cachedSkill = skills.find(
          (skill) => skill.key === cachedBestMove,
        );
        if (cachedSkill) {
          const nextState = applySkill(
            currentState,
            cachedSkill,
            config,
            conditionEffectsAtDepth,
            targetCompletion,
            conditionAtDepth,
          );
          if (nextState !== null) {
            const { searchState } = buildSearchStateForContinuation(
              currentState,
              cachedSkill,
              nextState,
              conditionEffectsAtDepth,
              conditionAtDepth,
              hasGuaranteedSafeStabilize,
              minimumGuaranteedContinuationStability,
            );
            chosenSkill = cachedSkill;
            chosenNextState = searchState;
          }
        }
      }

      // Fallback: greedy evaluation when cache miss or cached skill unavailable.
      if (!chosenSkill || !chosenNextState) {
        let bestScore = -Infinity;
        let bestCandidate: SearchMoveCandidate | null = null;
        const orderedFallbackCandidates = buildOrderedMoveCandidates(
          currentState,
          remainingDepth,
          conditionAtDepth,
          conditionQueueAtDepth,
          conditionEffectsAtDepth,
        );
        for (const candidate of orderedFallbackCandidates) {
          const skill = candidate.skill;
          const nextState = candidate.searchState;
          const score = scoreCandidateContinuation(
            candidate,
            evaluateFutureScoreAfterSkill(
              nextState,
              actionConsumesTurn(skill)
                ? Math.max(0, remainingDepth - 1)
                : remainingDepth,
              globalDepth + 1,
              conditionAtDepth,
              conditionQueueAtDepth,
              skill,
            ),
          );
          const scoredCandidate: SearchMoveCandidate = {
            ...candidate,
            orderingScore: score,
          };

          const scoreDelta = score - bestScore;
          const isClearImprovement = scoreDelta > scoreTieWindow;
          const isScoreTie =
            Math.abs(scoreDelta) <= scoreTieWindow && bestCandidate;
          const winsTie =
            isScoreTie &&
            compareMoveCandidatesForTie(
              scoredCandidate,
              bestCandidate!,
              currentState,
            ) > 0;

          if (isClearImprovement || winsTie || bestCandidate === null) {
            bestScore = score;
            bestCandidate = scoredCandidate;
            chosenSkill = skill;
            chosenNextState = nextState;
          }
        }
      }

      if (!chosenSkill || !chosenNextState) {
        break;
      }

      path.push(chosenSkill.name);
      // Always land on the chosen successor before deciding whether the craft
      // ends here. Skipping this assignment on auto-finish left finalState one
      // action behind the rotation (e.g. False Fusion setup without the push).
      currentState = chosenNextState;
      if (stateWillAutoFinish(chosenNextState)) {
        break;
      }

      const nextConditionState = getMostLikelyConditionStateAfterSkill(
        chosenNextState,
        conditionAtDepth,
        conditionQueueAtDepth,
        chosenSkill,
      );

      conditionAtDepth = nextConditionState.nextCondition;
      conditionQueueAtDepth = nextConditionState.nextQueue;
      if (actionConsumesTurn(chosenSkill)) currentDepth++;
    }

    return { path, finalState: currentState };
  }

  /**
   * Evaluate all first moves at a specific depth.
   */
  const rootConditionEffects = getConditionEffectsForConfig(
    config,
    normalizedCurrentCondition,
  );
  let unsafeRootRecommendationKeys = new Set<string>();
  const getRecommendationTieMetrics = createRecommendationTieMetrics(
    state,
    config,
    rootConditionEffects,
    targetCompletion,
    targetPerfection,
    normalizedCurrentCondition,
    modeCompGoal,
    modePerfGoal,
  );
  const compareRecommendationScores = (
    a: SkillRecommendation,
    b: SkillRecommendation,
  ): number => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > scoreTieWindow) {
      return scoreDiff;
    }

    const tieDiff = compareTieBreakMetrics(
      getRecommendationTieMetrics(a),
      getRecommendationTieMetrics(b),
    );
    if (tieDiff !== 0) {
      return tieDiff > 0 ? -1 : 1;
    }

    return a.skill.key.localeCompare(b.skill.key);
  };
  const orderRootRecommendations = (
    recommendations: SkillRecommendation[],
    unsafeKeys: ReadonlySet<string>,
  ): SkillRecommendation[] =>
    orderRecommendationsBySafety(
      recommendations,
      compareRecommendationScores,
      (recommendation) => unsafeKeys.has(recommendation.skill.key),
    );

  function findFollowUpSkill(
    stateAfterSkill: CraftingState,
    depthToSearch: number,
    depthIndex: number,
    conditionAtDepth: CraftingConditionType,
    nextConditionQueueAtDepth: CraftingConditionType[],
    displayState: CraftingState,
  ): SkillRecommendation['followUpSkill'] | undefined {
    if (stateWillAutoFinish(stateAfterSkill)) {
      return undefined;
    }
    if (isTerminalState(stateAfterSkill, config, conditionAtDepth)) {
      return undefined;
    }

    const followUpConditionEffects = getConditionEffectsForConfig(
      config,
      conditionAtDepth,
    );
    const skills = getAvailableSkills(
      stateAfterSkill,
      config,
      conditionAtDepth,
    );
    const maxRemainingDepth = Math.max(0, depthToSearch - depthIndex);
    const cachedBestMove =
      getCachedBestMoveKey(
        acceptedCache,
        stateAfterSkill,
        conditionAtDepth,
        nextConditionQueueAtDepth,
        maxRemainingDepth,
      ) ??
      probeCrossStepEntry(
        stateAfterSkill,
        conditionAtDepth,
        nextConditionQueueAtDepth,
        maxRemainingDepth,
      )?.bestMove ??
      null;
    if (cachedBestMove) {
      const cachedSkill = skills.find((skill) => skill.key === cachedBestMove);
      if (cachedSkill) {
        const { expectedGains, immediateGains, effectiveCosts } =
          calculateRecommendationGains(
            displayState,
            cachedSkill,
            config,
            followUpConditionEffects,
            conditionAtDepth,
            applySkill(
              displayState,
              cachedSkill,
              config,
              followUpConditionEffects,
              targetCompletion,
              conditionAtDepth,
            ),
          );
        return {
          name: cachedSkill.name,
          displayName: cachedSkill.displayName,
          type: cachedSkill.type,
          actionKind: cachedSkill.actionKind,
          icon: cachedSkill.icon,
          expectedGains,
          immediateGains,
          effectiveCosts,
        };
      }
    }

    const orderedFollowUpCandidates = buildOrderedMoveCandidates(
      stateAfterSkill,
      Math.max(1, maxRemainingDepth),
      conditionAtDepth,
      nextConditionQueueAtDepth,
      followUpConditionEffects,
    );
    if (orderedFollowUpCandidates.length === 0) {
      return undefined;
    }

    const fallbackCandidate = orderedFollowUpCandidates[0];
    const followUpSkill = fallbackCandidate.skill;
    const { expectedGains, immediateGains, effectiveCosts } =
      calculateRecommendationGains(
        displayState,
        followUpSkill,
        config,
        followUpConditionEffects,
        conditionAtDepth,
        applySkill(
          displayState,
          followUpSkill,
          config,
          followUpConditionEffects,
          targetCompletion,
          conditionAtDepth,
        ),
      );
    return {
      name: followUpSkill.name,
      displayName: followUpSkill.displayName,
      type: followUpSkill.type,
      actionKind: followUpSkill.actionKind,
      icon: followUpSkill.icon,
      expectedGains,
      immediateGains,
      effectiveCosts,
    };
  }

  function evaluateFirstMoves(
    depthToSearch: number,
    useDeepSearch: boolean,
  ): {
    recommendations: SkillRecommendation[];
    unsafeRecommendationKeys: Set<string>;
    completed: boolean;
    evaluatedDepth: number;
  } {
    const currentConditionEffects = getConditionEffectsForConfig(
      config,
      normalizedCurrentCondition,
    );
    const orderedCandidatesAll = buildOrderedMoveCandidates(
      state,
      depthToSearch,
      normalizedCurrentCondition,
      initialConditionQueue,
      currentConditionEffects,
    );
    // Worker-pool root partitioning: restrict this call to its slice of the
    // root candidates. Deeper frontiers always see the full move set.
    const rootSkillKeyFilter = cfg.rootSkillKeys
      ? new Set(cfg.rootSkillKeys)
      : null;
    const orderedCandidates = rootSkillKeyFilter
      ? orderedCandidatesAll.filter((candidate) =>
          rootSkillKeyFilter.has(candidate.skill.key),
        )
      : orderedCandidatesAll;
    const evaluatedFirstMoves: Array<
      SkillRecommendation & UnsafeCandidateClassification
    > = [];
    const candidateByKey = new Map<string, SearchMoveCandidate>();
    const unsafeRecommendationKeys = new Set<string>();

    // First pass: evaluate ALL first-level skills with basic scoring
    // This ensures we always have alternatives even if deep search times out
    for (const candidate of orderedCandidates) {
      const skill = candidate.skill;
      candidateByKey.set(skill.key, candidate);
      const newState = candidate.searchState;
      if (candidate.unsafeWithGuaranteedSafeAlternative) {
        unsafeRecommendationKeys.add(skill.key);
      }

      const firstMoveConditionState = getMostLikelyConditionStateAfterSkill(
        newState,
        normalizedCurrentCondition,
        initialConditionQueue,
        skill,
      );
      const terminalState = classifyTerminalState(
        newState,
        config,
        firstMoveConditionState.nextCondition,
      );
      const endsCraft = stateWillAutoFinish(newState);

      const { expectedGains, immediateGains, effectiveCosts } =
        calculateRecommendationGains(
          state,
          skill,
          config,
          currentConditionEffects,
          normalizedCurrentCondition,
          candidate.nextState,
        );
      const reasoning = generateReasoning(
        skill,
        state,
        expectedGains,
        targetCompletion,
        targetPerfection,
        { endsCraft },
      );

      const immediateScore = scoreCandidateContinuation(
        candidate,
        estimatePostMoveStateScore(
          newState,
          skill,
          normalizedCurrentCondition,
          initialConditionQueue,
        ),
      );

      evaluatedFirstMoves.push({
        skill,
        expectedGains,
        immediateGains,
        effectiveCosts,
        score: immediateScore,
        reasoning,
        consumesBuff: skill.isDisciplinedTouch === true,
        followUpSkill: undefined,
        endsCraft,
        endsCraftBelowTarget:
          (endsCraft || terminalState.isTerminal) &&
          !goalsMet(newState, targetCompletion, targetPerfection),
        requiresProbabilisticSurvival: candidate.requiresProbabilisticSurvival,
        failureEndsCraft: candidate.fatalTechniqueFailure,
        ...terminalState,
      });
    }

    const scored: SkillRecommendation[] = orderRootRecommendations(
      evaluatedFirstMoves.map(({ isTerminal, ...rec }) => rec),
      unsafeRecommendationKeys,
    );
    unsafeRootRecommendationKeys = unsafeRecommendationKeys;

    if (!useDeepSearch || depthToSearch <= 1) {
      return {
        recommendations: scored,
        unsafeRecommendationKeys,
        completed: true,
        evaluatedDepth: Math.min(1, depthToSearch),
      };
    }

    // Second pass: enhance scores with deep lookahead if budget allows.
    // Follow-up generation stays out of the critical path so recommendation
    // budget is spent on first-move ranking, not auxiliary UI details.
    const deepenedRecommendations = scored.map((rec) => ({ ...rec }));

    for (const rec of deepenedRecommendations) {
      if (checkBudget()) {
        break;
      }

      const candidate = candidateByKey.get(rec.skill.key);
      if (!candidate) continue;

      rec.score = scoreCandidateContinuation(
        candidate,
        evaluateFutureScoreAfterSkill(
          candidate.searchState,
          actionConsumesTurn(rec.skill)
            ? Math.max(0, depthToSearch - 1)
            : depthToSearch,
          1,
          normalizedCurrentCondition,
          initialConditionQueue,
          rec.skill,
        ),
      );
    }

    if (shouldTerminate) {
      return {
        recommendations: scored,
        unsafeRecommendationKeys,
        completed: false,
        evaluatedDepth: 1,
      };
    }

    return {
      recommendations: orderRootRecommendations(
        deepenedRecommendations,
        unsafeRecommendationKeys,
      ),
      unsafeRecommendationKeys,
      completed: true,
      evaluatedDepth: depthToSearch,
    };
  }

  function populateFollowUpSkills(
    recommendations: SkillRecommendation[],
    depthToSearch: number,
  ): void {
    if (recommendations.length === 0) {
      return;
    }

    const currentConditionEffects = getConditionEffectsForConfig(
      config,
      normalizedCurrentCondition,
    );
    const rootAvailableSkills = getAvailableSkills(
      state,
      config,
      normalizedCurrentCondition,
    );
    const {
      hasGuaranteedSafeStabilize,
      minimumGuaranteedContinuationStability,
    } = getGuaranteedSafeStabilizeContext(
      state,
      rootAvailableSkills,
      currentConditionEffects,
      normalizedCurrentCondition,
      true,
    );
    const fallbackFollowUpCount = 3;

    for (
      let index = 0;
      index < Math.min(fallbackFollowUpCount, recommendations.length);
      index++
    ) {
      const rec = recommendations[index];
      const displayStateAfterSkill = applySkill(
        state,
        rec.skill,
        config,
        currentConditionEffects,
        targetCompletion,
        normalizedCurrentCondition,
      );
      if (displayStateAfterSkill === null) {
        continue;
      }
      const { searchState: stateAfterSkill, presentationState } =
        buildSearchStateForContinuation(
          state,
          rec.skill,
          displayStateAfterSkill,
          currentConditionEffects,
          normalizedCurrentCondition,
          hasGuaranteedSafeStabilize,
          minimumGuaranteedContinuationStability,
        );

      const followUpConditionState = getMostLikelyConditionStateAfterSkill(
        stateAfterSkill,
        normalizedCurrentCondition,
        initialConditionQueue,
        rec.skill,
      );
      // Follow-up display must not consume the remaining search budget after
      // ranking is finished. Use cache-probed best moves first, then the
      // shallow ordered fallback inside findFollowUpSkill.
      rec.followUpSkill = findFollowUpSkill(
        stateAfterSkill,
        depthToSearch,
        1,
        followUpConditionState.nextCondition,
        followUpConditionState.nextQueue,
        presentationState,
      );
    }
  }

  const depthPlan = (() => {
    if (!cfg.useIterativeDeepening || depth <= 1) {
      return [depth];
    }
    const minDepth = Math.max(
      1,
      Math.min(cfg.iterativeDeepeningMinDepth, depth),
    );
    const depths: number[] = [];
    for (let d = minDepth; d <= depth; d++) {
      depths.push(d);
    }
    return depths;
  })();

  const baselineDepth = depth > 0 ? 1 : 0;
  const baselineResult = evaluateFirstMoves(baselineDepth, false);
  let usedDepth = baselineResult.evaluatedDepth;
  let scoredSkills: SkillRecommendation[] = baselineResult.recommendations;
  unsafeRootRecommendationKeys = baselineResult.unsafeRecommendationKeys;

  if (baselineResult.recommendations.length > 0) {
    metrics.depthReached = baselineResult.evaluatedDepth;
  }

  // Early exit stability tracking: stop deepening when the top recommendation
  // has been the same for several consecutive fully completed passes with a
  // comfortable score margin. Requires a minimum depth so trivial 1-step states
  // don't exit before a meaningful frontier is established. The minimum depth
  // sits far below the old 35%-of-depth gate: replay instrumentation shows
  // real 2s searches are time-bound around depth 3-7, where the old gate
  // (depth 22+ for a 64-deep plan) could never fire. The margin and
  // risky-challenger checks stay conservative so contested states keep
  // searching.
  const EARLY_EXIT_STABLE_PASSES = 3;
  const EARLY_EXIT_MIN_DEPTH = baselineDepth + 2;
  const EARLY_EXIT_MARGIN_MULTIPLIER = 10;
  const recentTopKeys: string[] = [];
  const isPartitionedRoot =
    Array.isArray(cfg.rootSkillKeys) && cfg.rootSkillKeys.length > 0;
  let planIndex = 0;

  const deepen = (): boolean => {
    while (
      planIndex < depthPlan.length &&
      depthPlan[planIndex] <= baselineDepth
    ) {
      planIndex++;
    }
    if (planIndex >= depthPlan.length || checkBudget()) {
      return false;
    }

    const candidateDepth = depthPlan[planIndex++];
    const candidateResult = evaluateFirstMoves(candidateDepth, true);
    const candidateSkills = candidateResult.recommendations;
    const candidateUnsafeKeys = candidateResult.unsafeRecommendationKeys;
    const iterationCompleted = candidateResult.completed;
    const evaluatedDepth = candidateResult.evaluatedDepth;

    // Preserve the last fully completed iteration. A deeper pass that hits a
    // budget limit mid-evaluation is only a partial frontier and should not
    // overwrite a fully completed shallower pass.
    if (iterationCompleted && candidateSkills.length > 0) {
      scoredSkills = candidateSkills;
      unsafeRootRecommendationKeys = candidateUnsafeKeys;
      usedDepth = evaluatedDepth;
      acceptedCache = new Map(cache);
      metrics.depthReached = evaluatedDepth;

      // Disable per-partition earlyExit when root moves are partitioned across
      // workers so one partition doesn't stop shallower than its siblings.
      if (!isPartitionedRoot && evaluatedDepth >= EARLY_EXIT_MIN_DEPTH) {
        const topRecommendation = candidateSkills[0];
        const topKey = topRecommendation?.skill?.key ?? '';
        recentTopKeys.push(topKey);
        if (recentTopKeys.length > EARLY_EXIT_STABLE_PASSES) {
          recentTopKeys.shift();
        }
        const topScore = topRecommendation?.score ?? -Infinity;
        const runnerUpScore = candidateSkills[1]?.score ?? -Infinity;
        const margin = topScore - runnerUpScore;
        const stableMarginThreshold = Math.max(
          EARLY_EXIT_MARGIN_MULTIPLIER * scoreTieWindow,
          scoringCtx.avgGainPerTurn * 2,
        );
        const isTopKeyStable =
          recentTopKeys.length === EARLY_EXIT_STABLE_PASSES &&
          recentTopKeys.every((k) => k === recentTopKeys[0]) &&
          recentTopKeys[0] !== '';
        const hasRiskyNearTopLine = candidateSkills
          .slice(1, Math.min(4, candidateSkills.length))
          .some(
            (rec) =>
              topScore - rec.score <= stableMarginThreshold &&
              (rec.endsCraft ||
                rec.requiresProbabilisticSurvival === true ||
                candidateUnsafeKeys.has(rec.skill.key)),
          );
        if (
          isTopKeyStable &&
          margin > stableMarginThreshold &&
          !hasRiskyNearTopLine
        ) {
          metrics.earlyExit = {
            reason: 'stableRecommendation',
            depth: evaluatedDepth,
            stablePasses: EARLY_EXIT_STABLE_PASSES,
            scoreMargin: margin,
          };
          return false;
        }
      }
    }

    if (shouldTerminate) {
      return false;
    }

    while (
      planIndex < depthPlan.length &&
      depthPlan[planIndex] <= baselineDepth
    ) {
      planIndex++;
    }
    return planIndex < depthPlan.length && !checkBudget();
  };

  /** Best finished line found for a root move, and the moves that follow it. */
  interface FinishLine {
    score: number;
    path: string[];
    exact: boolean;
  }
  let finishLines = new Map<string, FinishLine>();
  let finishProbeWidth = FINISH_PROBE_FIRST_WIDTH;
  let finishProbeRoots: Array<{
    root: SearchMoveCandidate;
    plan: string[];
  }> | null = null;

  const finishBudgetSpent = (): boolean =>
    cfg.shouldAbort?.() === true ||
    Date.now() - startTime > cfg.timeBudgetMs ||
    metrics.nodesExplored >= cfg.maxNodes;

  interface ProbeLine {
    state: CraftingState;
    condition: CraftingConditionType;
    queue: CraftingConditionType[];
    moves: SearchMoveCandidate[];
    order: number;
    /** What the craft would pay out if it ended here. */
    payout: number;
    /**
     * The payout after the survival and upkeep penalties of the moves so far.
     * Only compares lines that are otherwise alike: ranking the beam by it
     * starves risky setups that later moves would have rescued.
     */
    settled: number;
    /** Still following the line the main search found. */
    planned: boolean;
  }

  const payoutOf = (
    candidate: CraftingState,
    condition: CraftingConditionType,
  ): number => scoreStateWithTerminalPenalty(candidate, condition, true);

  const rootPayout = payoutOf(state, normalizedCurrentCondition);

  /** Score of a line once every move on it has paid its own penalties. */
  const scoreLine = (moves: SearchMoveCandidate[], end: number): number =>
    moves.reduceRight(
      (score, move) => scoreCandidateContinuation(move, score),
      end,
    );

  // With an effect gated on Qi or Stability, having more is not always better.
  const moreResourcesNeverHurt = !hasResourceCondition([
    config.skills,
    Array.from(state.buffs.values()),
  ]);

  /** Everything besides Qi, Stability and the bars that shapes later turns. */
  const setupKeyOf = ({ state: end, condition, queue }: ProbeLine): string =>
    [...end.getCacheKey().split(':').slice(4), condition, ...queue].join(':');

  /**
   * Keep the lines worth playing on. The usual ordering score values setup but
   * not progress inside a band, so on its own it fills the beam with equally
   * scored lines that only burn resources. Lines with no advantage over
   * another are dropped, then the seats alternate between the best payout with
   * unspent resources priced in, the best payout now and the best setup.
   */
  function selectProbeLines(
    lines: ProbeLine[],
    width: number,
    resourceValue: number,
  ): { kept: ProbeLine[]; dropped: boolean } {
    const setups = new Map<string, ProbeLine[]>();
    for (const line of lines) {
      const key = setupKeyOf(line);
      const group = setups.get(key);
      if (group) group.push(line);
      else setups.set(key, [line]);
    }
    const outclassed = (line: ProbeLine, group: ProbeLine[]): boolean =>
      group.some(
        (other) =>
          moreResourcesNeverHurt &&
          other !== line &&
          other.settled >= line.settled &&
          other.state.completion >= line.state.completion &&
          other.state.perfection >= line.state.perfection &&
          other.state.qi >= line.state.qi &&
          other.state.stability >= line.state.stability &&
          other.state.maxStability >= line.state.maxStability,
      );
    const useful = Array.from(setups.values()).flatMap((group) =>
      group.filter((line) => line.planned || !outclassed(line, group)),
    );
    if (useful.length <= width) return { kept: useful, dropped: false };
    const potential = ({ state: end, payout }: ProbeLine): number =>
      payout +
      resourceValue *
        (end.qi / Math.max(1, state.qi) +
          end.stability / Math.max(1, state.initialMaxStability));
    const rankings = [
      potential,
      ({ payout }: ProbeLine): number => payout,
      ({ order }: ProbeLine): number => order,
    ].map((value) => [...useful].sort((a, b) => value(b) - value(a)));
    const kept = new Set(useful.filter(({ planned }) => planned));
    for (let rank = 0; kept.size < width; rank++) {
      for (const ranking of rankings) {
        if (kept.size < width) kept.add(ranking[rank]);
      }
    }
    return { kept: Array.from(kept), dropped: true };
  }

  /**
   * Play one root move to the end of the craft with a breadth-first beam. A
   * depth-limited leaf has to guess what the remaining Qi and Stability are
   * worth; a finished line has already spent them.
   *
   * Returns null when the budget ran out. `exact` means no line was dropped.
   */
  function probeFinish(
    root: SearchMoveCandidate,
    plan: readonly string[],
    width: number,
  ): FinishLine | null {
    let best: Omit<FinishLine, 'exact'> = { score: -Infinity, path: [] };
    let exact = true;
    // What spending everything has bought so far, or one whole craft's worth.
    const resourceValue =
      FINISH_PROBE_RESOURCE_SHARE *
      Math.max(
        totalTargetMagnitudeForOrdering,
        ...Array.from(finishLines.values(), ({ score }) => score - rootPayout),
      );
    const settle = (
      finished: CraftingState,
      condition: CraftingConditionType,
      moves: SearchMoveCandidate[],
    ): void => {
      const score = scoreLine(moves, payoutOf(finished, condition));
      if (score > best.score) {
        best = { score, path: moves.slice(1).map(({ skill }) => skill.name) };
      }
    };
    const advance = (
      move: SearchMoveCandidate,
      condition: CraftingConditionType,
      queue: CraftingConditionType[],
    ) =>
      getMostLikelyConditionStateAfterSkill(
        move.searchState,
        condition,
        queue,
        move.skill,
      );
    if (stateWillAutoFinish(root.searchState)) {
      settle(root.searchState, normalizedCurrentCondition, [root]);
      return { ...best, exact };
    }
    const first = advance(
      root,
      normalizedCurrentCondition,
      initialConditionQueue,
    );
    let frontier: ProbeLine[] = [
      {
        state: root.searchState,
        condition: first.nextCondition,
        queue: first.nextQueue,
        moves: [root],
        order: 0,
        payout: 0,
        settled: 0,
        planned: plan.length > 0,
      },
    ];
    for (
      let turn = 0;
      turn < FINISH_PROBE_MAX_TURNS && frontier.length > 0;
      turn++
    ) {
      const next = new Map<string, ProbeLine>();
      for (const line of frontier) {
        if (finishBudgetSpent()) return null;
        const moves = buildOrderedMoveCandidates(
          line.state,
          1,
          line.condition,
          line.queue,
          getConditionEffectsForConfig(config, line.condition),
        );
        metrics.nodesExplored++;
        if (moves.length === 0) {
          settle(line.state, line.condition, line.moves);
          continue;
        }
        for (const move of moves) {
          const planned = line.planned && move.skill.name === plan[turn];
          const path = [...line.moves, move];
          if (stateWillAutoFinish(move.searchState)) {
            settle(move.searchState, line.condition, path);
            continue;
          }
          const after = advance(move, line.condition, line.queue);
          const key = `${move.searchState.getCacheKey()}:${move.searchState.completion}:${move.searchState.perfection}:${after.nextCondition}:${after.nextQueue.join()}`;
          const payout = payoutOf(move.searchState, line.condition);
          const settled = scoreLine(path, payout);
          const known = next.get(key);
          if (
            known &&
            (known.planned ||
              known.settled > settled ||
              (known.settled === settled && known.order >= move.orderingScore))
          ) {
            if (planned) known.planned = true;
            continue;
          }
          next.set(key, {
            state: move.searchState,
            condition: after.nextCondition,
            queue: after.nextQueue,
            moves: path,
            order: move.orderingScore,
            payout,
            settled,
            planned,
          });
        }
      }
      const { kept, dropped } = selectProbeLines(
        Array.from(next.values()),
        width,
        resourceValue,
      );
      if (dropped) exact = false;
      frontier = kept;
    }
    if (frontier.length > 0) exact = false;
    return { ...best, exact };
  }

  /** The follow-up line the main search stored behind a root move. */
  function planAfter(candidate: SearchMoveCandidate): string[] {
    const { nextCondition, nextQueue } = getMostLikelyConditionStateAfterSkill(
      candidate.searchState,
      normalizedCurrentCondition,
      initialConditionQueue,
      candidate.skill,
    );
    return findOptimalPath(
      candidate.searchState,
      actionConsumesTurn(candidate.skill)
        ? Math.max(0, usedDepth - 1)
        : usedDepth,
      1,
      nextCondition,
      nextQueue,
    ).path;
  }

  /**
   * Contenders by the usual ranking plus the best raw scores, because the
   * ranking puts every move that may end the craft early behind every move
   * that cannot, however much better it finishes.
   */
  function selectFinishProbeRoots(): NonNullable<typeof finishProbeRoots> {
    const byKey = new Map(
      buildOrderedMoveCandidates(
        state,
        1,
        normalizedCurrentCondition,
        initialConditionQueue,
        rootConditionEffects,
      ).map((candidate) => [candidate.skill.key, candidate]),
    );
    const byScore = [...scoredSkills].sort((a, b) => b.score - a.score);
    const [plannedName, ...plannedRest] = cfg.previousPlan ?? [];
    const keys = new Set<string>();
    for (const { skill } of scoredSkills) {
      if (skill.name === plannedName) keys.add(skill.key);
    }
    for (let i = 0; i < scoredSkills.length; i++) {
      for (const list of [scoredSkills, byScore]) {
        if (keys.size < cfg.finishProbeRoots) keys.add(list[i].skill.key);
      }
    }
    const roots: NonNullable<typeof finishProbeRoots> = [];
    for (const key of Array.from(keys)) {
      const root = byKey.get(key);
      if (!root) continue;
      const plan =
        root.skill.name === plannedName ? plannedRest : planAfter(root);
      roots.push({ root, plan });
    }
    return roots;
  }

  function acceptFinishPass(pass: Map<string, FinishLine>): void {
    finishLines = pass;
    metrics.finishProbe = {
      width: finishProbeWidth,
      tieWindow: scoreTieWindow,
    };
  }

  /** One widening pass over the contenders. */
  function stepFinishProbe(): boolean {
    if (!reservesFinishProbe) return false;
    if (finishBudgetSpent()) return false;
    finishProbeRoots ??= selectFinishProbeRoots();
    const pass = new Map(finishLines);
    let exact = true;
    for (const { root, plan } of finishProbeRoots) {
      const known = pass.get(root.skill.key);
      if (known?.exact) continue;
      const line = probeFinish(root, plan, finishProbeWidth);
      if (!line) {
        // Later passes are wider, so a partial one would favor its own lines.
        // A partial first pass is all that slow PCs and big rosters get.
        if (finishLines.size === 0 && pass.size > 1) acceptFinishPass(pass);
        return false;
      }
      exact = exact && line.exact;
      if (!known || line.exact || line.score > known.score)
        pass.set(root.skill.key, line);
    }
    acceptFinishPass(pass);
    finishProbeWidth *= 2;
    return !exact && finishProbeWidth <= FINISH_PROBE_MAX_WIDTH;
  }

  let deepening = true;
  const step = (): boolean => {
    setCritConversion(config.critConversion);
    if (!deepening) return stepFinishProbe();
    deepening = deepen();
    return deepening || (reservesFinishProbe && !finishBudgetSpent());
  };

  const finalize = (): SearchResult => {
    setCritConversion(config.critConversion);
    if (metrics.depthReached === 0) {
      metrics.depthReached = usedDepth;
    }

    // Publish this call's accepted (completed-pass) frontier into the
    // cross-step table so the next step of this craft scope can reuse it.
    // acceptedCache is empty when no pass completed, so truncated searches
    // never publish partial frontiers.
    if (crossStepTable && acceptedCache.size > 0) {
      acceptedCache.forEach((entry, key) => {
        crossStepTable.set(key, entry);
      });
    }

    if (scoredSkills.length === 0) {
      metrics.timeTakenMs = Date.now() - startTime;
      return {
        status: 'blocked',
        recommendation: null,
        alternativeSkills: [],
        isTerminal: true,
        targetsMet: targetsMetForCurrentMode(state),
        blockedReasons: getBlockedSkillReasons(
          state,
          config,
          normalizedCurrentCondition,
        ),
        searchMetrics: metrics,
      };
    }

    const rankedSkills = rankRecommendations(
      scoredSkills,
      scoreTieWindow,
      unsafeRootRecommendationKeys,
      (a, b) => {
        return compareTieBreakMetrics(
          getRecommendationTieMetrics(a),
          getRecommendationTieMetrics(b),
        );
      },
    );
    finishLines.forEach((line, key) => {
      const probed = rankedSkills.find((entry) => entry.skill.key === key);
      if (probed && Number.isFinite(line.score)) {
        probed.finishScore = line.score;
        probed.finishExact = line.exact;
      }
    });
    promoteBestFinisher(rankedSkills, scoreTieWindow);
    populateFollowUpSkills(rankedSkills, usedDepth);
    populateSetupHints(
      rankedSkills,
      state,
      config,
      targetCompletion,
      normalizedCurrentCondition,
    );

    // Find the optimal rotation starting from the best first move
    const bestFirstMove = rankedSkills[0].skill;
    const currentConditionEffects = getConditionEffectsForConfig(
      config,
      normalizedCurrentCondition,
    );
    const stateAfterFirstMoveDisplay = applySkill(
      state,
      bestFirstMove,
      config,
      currentConditionEffects,
      targetCompletion,
      normalizedCurrentCondition,
    );
    const rootAvailableSkillsForRotation = getAvailableSkills(
      state,
      config,
      normalizedCurrentCondition,
    );
    const {
      hasGuaranteedSafeStabilize: rotationHasGuaranteedSafeStabilize,
      minimumGuaranteedContinuationStability:
        rotationMinimumGuaranteedContinuationStability,
    } = getGuaranteedSafeStabilizeContext(
      state,
      rootAvailableSkillsForRotation,
      currentConditionEffects,
      normalizedCurrentCondition,
      true,
    );

    let optimalRotation: string[] = [bestFirstMove.name];
    let expectedFinalState: SearchResult['expectedFinalState'] = undefined;

    // The rotation carries internal names so callers can match it against
    // `SkillDefinition.name`; the labels are resolved once here for display.
    const rotationLabelsByName = new Map<string, string>();
    for (const skill of config.skills) {
      rotationLabelsByName.set(skill.name, techniqueDisplayName(skill));
    }
    const rotationLabelForName = (name: string): string =>
      rotationLabelsByName.get(name) ?? name;

    if (stateAfterFirstMoveDisplay) {
      const {
        searchState: stateAfterFirstMove,
        presentationState: stateAfterFirstMoveForDisplay,
      } = buildSearchStateForContinuation(
        state,
        bestFirstMove,
        stateAfterFirstMoveDisplay,
        currentConditionEffects,
        normalizedCurrentCondition,
        rotationHasGuaranteedSafeStabilize,
        rotationMinimumGuaranteedContinuationStability,
      );
      const firstMoveConditionState = getMostLikelyConditionStateAfterSkill(
        stateAfterFirstMove,
        normalizedCurrentCondition,
        initialConditionQueue,
        bestFirstMove,
      );
      const finishLine = finishLines.get(bestFirstMove.key);
      const path =
        finishLine?.path ??
        findOptimalPath(
          stateAfterFirstMove,
          actionConsumesTurn(bestFirstMove)
            ? Math.max(0, usedDepth - 1)
            : usedDepth,
          1,
          firstMoveConditionState.nextCondition,
          firstMoveConditionState.nextQueue,
        ).path;
      optimalRotation = [bestFirstMove.name, ...path];

      // Ensure the top recommendation's follow-up matches the rotation.
      // findFollowUpSkill may diverge from the rotation under budget pressure
      // (shallow fallback), but the rotation uses cache-probed bestMove entries
      // which are more authoritative.  If the rotation's second move differs
      // from the current follow-up, update it.
      if (path.length > 0) {
        const rotationSecondSkillName = path[0];
        const topRec = rankedSkills[0];
        if (
          topRec &&
          topRec.skill.key === bestFirstMove.key &&
          (!topRec.followUpSkill ||
            topRec.followUpSkill.name !== rotationSecondSkillName)
        ) {
          const secondSkill = config.skills.find(
            (s) => s.name === rotationSecondSkillName,
          );
          if (secondSkill) {
            const secondConditionEffects = getConditionEffectsForConfig(
              config,
              firstMoveConditionState.nextCondition,
            );
            const { expectedGains, immediateGains, effectiveCosts } =
              calculateRecommendationGains(
                stateAfterFirstMoveForDisplay,
                secondSkill,
                config,
                secondConditionEffects,
                firstMoveConditionState.nextCondition,
                applySkill(
                  stateAfterFirstMoveForDisplay,
                  secondSkill,
                  config,
                  secondConditionEffects,
                  targetCompletion,
                  firstMoveConditionState.nextCondition,
                ),
              );
            topRec.followUpSkill = {
              name: secondSkill.name,
              displayName: secondSkill.displayName,
              type: secondSkill.type,
              actionKind: secondSkill.actionKind,
              icon: secondSkill.icon,
              expectedGains,
              immediateGains,
              effectiveCosts,
            };
          }
        }
      }

      // The path was chosen from survival-conditioned resources, so replay it
      // from the same states: the planned end state describes the line in which
      // the plan survives, and every listed step stays playable. The first
      // move's own preview above keeps its EV resources.
      let finalState = stateAfterFirstMove;
      let displayCondition = firstMoveConditionState.nextCondition;
      let displayQueue = firstMoveConditionState.nextQueue;
      for (const name of path) {
        if (
          stateWillAutoFinish(finalState) ||
          isTerminalState(finalState, config, displayCondition)
        ) {
          break;
        }
        const skill = config.skills.find(
          (candidate) => candidate.name === name,
        );
        if (!skill) break;
        const effects = getConditionEffectsForConfig(config, displayCondition);
        const available = getAvailableSkills(
          finalState,
          config,
          displayCondition,
        );
        const safeContext = getGuaranteedSafeStabilizeContext(
          finalState,
          available,
          effects,
          displayCondition,
          true,
        );
        const next = applySkill(
          finalState,
          skill,
          config,
          effects,
          targetCompletion,
          displayCondition,
        );
        if (!next) break;
        finalState = buildSearchStateForContinuation(
          finalState,
          skill,
          next,
          effects,
          displayCondition,
          safeContext.hasGuaranteedSafeStabilize,
          safeContext.minimumGuaranteedContinuationStability,
        ).searchState;
        const nextCondition = getMostLikelyConditionStateAfterSkill(
          finalState,
          displayCondition,
          displayQueue,
          skill,
        );
        displayCondition = nextCondition.nextCondition;
        displayQueue = nextCondition.nextQueue;
      }

      // Calculate turns remaining (estimate based on progress needed)
      const compRemaining = Math.max(
        0,
        effectiveCompGoal - finalState.completion,
      );
      const perfRemaining = Math.max(
        0,
        effectivePerfGoal - finalState.perfection,
      );
      const projectedSuccessChance = calculateFinishSuccessChance(
        finalState,
        targetCompletion,
      );
      const turnsRemaining = stateWillAutoFinish(finalState)
        ? 0
        : estimateTurnsRemainingFromContext(
            compRemaining,
            perfRemaining,
            scoringCtx,
          );

      expectedFinalState = {
        targetsMet: targetsMetForCurrentMode(finalState),
        outcomeProjection: buildOutcomeProjection(finalState, outcomeBands),
        completion: finalState.completion,
        perfection: finalState.perfection,
        stability: finalState.stability,
        maxStability: finalState.maxStability,
        qi: finalState.qi,
        turnsRemaining: turnsRemaining > 0 ? turnsRemaining : 0,
        projectedSuccessChance,
      };
    }

    // Record final metrics
    metrics.timeTakenMs = Date.now() - startTime;

    return {
      status: 'live',
      recommendation: rankedSkills[0],
      alternativeSkills: rankedSkills.slice(1),
      isTerminal: false,
      targetsMet: targetsMetForCurrentMode(state),
      optimalRotation,
      optimalRotationLabels: optimalRotation.map(rotationLabelForName),
      expectedFinalState,
      searchMetrics: metrics,
    };
  };

  return { step, finalize };
}
