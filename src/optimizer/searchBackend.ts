/**
 * Pool-capable search backend plumbing.
 *
 * This module is the optimizer-side half of the worker protocol: the wire
 * format for search inputs (the mod layer ships them across
 * `postMessage`), the deterministic root-partition helper, and the merge
 * that reassembles partitioned results. It stays pure per the optimizer
 * boundary rule — the worker entry and the mod-layer client both import
 * from here, never the other way round.
 *
 * Merge semantics (also documented in
 * `docs/ENGINE_DECISIONS.md`):
 *
 * - TypeScript beam search: root candidates are partitioned across workers
 *   by stride (`key i % N`), each worker searches its subset at full
 *   depth/budget, and ranked candidates merge by survival safety, score and a skill-key
 *   tiebreak. Per-candidate deep scores are absolute (not relative to the
 *   root sibling set), so the merged ranking matches an unpartitioned
 *   search up to the per-partition early-exit frontier.
 */

import { CraftingState, type CraftingStateData } from './state';
import type { OptimizerConfig } from './skills';
import {
  findBestSkill,
  createLookaheadSearchSession,
  orderRecommendationsBySafety,
  promoteBestFinisher,
  recomputeQualityRatings,
  type LookaheadSearchSession,
  type CraftingConditionType,
  type SearchConfig,
  type SearchResult,
  type SkillRecommendation,
} from './search';

// ── Worker protocol ─────────────────────────────────────────────────────────
// Shared by the worker entry (`src/worker/searchWorker.ts`) and the
// mod-layer client (`src/modContent/searchBackendClient.ts`).

export interface SearchWorkerProbeRequest {
  kind: 'probe';
}

export interface SearchWorkerSearchRequest {
  kind: 'search';
  /** Cancellation/staleness token; replies with a stale epoch are dropped. */
  epoch: number;
  /** Cross-step cache scope signature; the worker drops its table on change. */
  scope: string;
  partition: { index: number; of: number };
  /** Every key that could appear at the root; the worker strides its slice. */
  rootSkillKeys: string[];
  input: PlainSearchInput;
}

export interface SearchWorkerCancelRequest {
  kind: 'cancel';
  epoch: number;
}

export type SearchWorkerRequest =
  | SearchWorkerProbeRequest
  | SearchWorkerSearchRequest
  | SearchWorkerCancelRequest;

export interface SearchWorkerProbeResponse {
  kind: 'probe';
  ok: true;
}

export interface SearchWorkerResultResponse {
  kind: 'result';
  epoch: number;
  result: SearchResult;
}

export interface SearchWorkerErrorResponse {
  kind: 'error';
  epoch: number;
  message: string;
}

export type SearchWorkerResponse =
  | SearchWorkerProbeResponse
  | SearchWorkerResultResponse
  | SearchWorkerErrorResponse;

/** Everything a backend needs to run one recommendation search. */
export interface SearchBackendInput {
  state: CraftingState;
  config: OptimizerConfig;
  targetCompletion: number;
  targetPerfection: number;
  lookaheadDepth: number;
  currentCondition?: CraftingConditionType;
  forecast: CraftingConditionType[];
  searchConfig: Partial<SearchConfig>;
}

/** Run a search input in-process (the sync backend and the worker share this). */
export function runSearchBackendInput(input: SearchBackendInput): SearchResult {
  return findBestSkill(
    input.state,
    input.config,
    input.targetCompletion,
    input.targetPerfection,
    false,
    input.lookaheadDepth,
    input.currentCondition,
    input.forecast,
    input.searchConfig,
  );
}

/**
 * Create a depth-stepping session for cooperative cancellation between
 * iterative-deepening passes in Web Workers.
 */
export function createSearchBackendSession(
  input: SearchBackendInput,
): LookaheadSearchSession {
  return createLookaheadSearchSession(
    input.state,
    input.config,
    input.targetCompletion,
    input.targetPerfection,
    input.lookaheadDepth,
    input.currentCondition,
    input.forecast,
    input.searchConfig,
  );
}

// ── Wire format ─────────────────────────────────────────────────────────────
// Structured clone cannot carry class instances or Maps, so the state and
// config cross as plain records. The field list mirrors
// `CraftingStateData`; a missing field here silently drops live game state
// into the worker, so `searchBackend.test.ts` pins a byte-identical
// round-trip over every replay fixture.

type PlainCraftingState = {
  [K in keyof CraftingStateData]-?: CraftingStateData[K] extends Map<
    string,
    infer Value
  >
    ? Record<string, Value>
    :
        | Exclude<CraftingStateData[K], undefined>
        | (undefined extends CraftingStateData[K] ? null : never);
};

export interface PlainSearchInput {
  state: PlainCraftingState;
  config: Record<string, unknown>;
  targetCompletion: number;
  targetPerfection: number;
  lookaheadDepth: number;
  currentCondition: string | null;
  forecast: string[];
  searchConfig: Record<string, unknown>;
}

function mapToRecord<T>(map: Map<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  map.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function recordToMap<T>(record: unknown): Map<string, T> {
  return new Map(
    Object.entries((record as Record<string, T> | null | undefined) ?? {}),
  );
}

export function serializeSearchInput(
  input: SearchBackendInput,
): PlainSearchInput {
  const state = input.state;
  return {
    state: {
      qi: state.qi,
      qiDroplets: state.qiDroplets,
      maxQiDroplets: state.maxQiDroplets,
      qiCostReduction: state.qiCostReduction,
      qiCostPenalty: state.qiCostPenalty,
      stabilityCostReduction: state.stabilityCostReduction,
      stabilityCostPenalty: state.stabilityCostPenalty,
      itemEffectiveness: state.itemEffectiveness,
      stability: state.stability,
      initialMaxStability: state.initialMaxStability,
      stabilityPenalty: state.stabilityPenalty,
      completion: state.completion,
      perfection: state.perfection,
      critChance: state.critChance,
      critMultiplier: state.critMultiplier,
      overcrit: state.overcrit,
      overcritCapBonus: state.overcritCapBonus,
      refinementCritChance: state.refinementCritChance,
      successChanceBonus: state.successChanceBonus,
      poolCostFlat: state.poolCostFlat,
      poolCostPercentage: state.poolCostPercentage,
      stabilityCostPercentage: state.stabilityCostPercentage,
      controlBuffTurns: state.controlBuffTurns,
      intensityBuffTurns: state.intensityBuffTurns,
      controlBuffMultiplier: state.controlBuffMultiplier,
      intensityBuffMultiplier: state.intensityBuffMultiplier,
      toxicity: state.toxicity,
      maxToxicity: state.maxToxicity,
      harmony: state.harmony,
      conditionGenerationHarmony: state.conditionGenerationHarmony ?? null,
      harmonyData: state.harmonyData ?? null,
      step: state.step,
      completionBonus: state.completionBonus,
      consumedPillsThisTurn: state.consumedPillsThisTurn,
      cooldowns: mapToRecord(state.cooldowns),
      items: mapToRecord(state.items),
      buffs: mapToRecord(state.buffs),
      nativeVariables: state.nativeVariables ?? null,
      history: state.history ?? [],
    },
    config: input.config as unknown as Record<string, unknown>,
    targetCompletion: input.targetCompletion,
    targetPerfection: input.targetPerfection,
    lookaheadDepth: input.lookaheadDepth,
    currentCondition: input.currentCondition ?? null,
    forecast: [...input.forecast],
    // Strip non-serializable entries (transpositionCache, shouldAbort); the
    // worker installs its own per-instance table and abort hook.
    searchConfig: stripInProcessOnlySearchConfig(input.searchConfig),
  };
}

export function reviveSearchInput(plain: PlainSearchInput): SearchBackendInput {
  const stateRecord = plain.state;
  return {
    state: new CraftingState({
      ...(stateRecord as unknown as ConstructorParameters<
        typeof CraftingState
      >[0]),
      conditionGenerationHarmony:
        typeof stateRecord.conditionGenerationHarmony === 'number'
          ? stateRecord.conditionGenerationHarmony
          : undefined,
      cooldowns: recordToMap(stateRecord.cooldowns),
      items: recordToMap(stateRecord.items),
      buffs: recordToMap(stateRecord.buffs),
      harmonyData:
        (stateRecord.harmonyData as CraftingState['harmonyData']) ?? undefined,
      nativeVariables:
        (stateRecord.nativeVariables as CraftingState['nativeVariables']) ??
        undefined,
    }),
    config: plain.config as unknown as OptimizerConfig,
    targetCompletion: plain.targetCompletion,
    targetPerfection: plain.targetPerfection,
    lookaheadDepth: plain.lookaheadDepth,
    currentCondition: (plain.currentCondition ?? undefined) as
      | CraftingConditionType
      | undefined,
    forecast: plain.forecast as CraftingConditionType[],
    searchConfig: plain.searchConfig as Partial<SearchConfig>,
  };
}

/**
 * SearchConfig fields that must not cross the wire: the transposition table
 * (per-instance by steering rule) and the cooperative-abort callback (a
 * function). Everything else is plain data.
 */
function stripInProcessOnlySearchConfig(
  searchConfig: Partial<SearchConfig>,
): Record<string, unknown> {
  const { transpositionCache, shouldAbort, ...serializable } = searchConfig;
  return serializable as Record<string, unknown>;
}

// ── Root partitioning ───────────────────────────────────────────────────────

/**
 * Deterministic stride partition of the root candidate key space. The client
 * partitions real roster keys; unavailable keys never materialize as candidates.
 */
export function partitionRootSkillKeys(
  allRootKeys: readonly string[],
  partitionIndex: number,
  partitionCount: number,
): string[] {
  if (partitionCount <= 1) {
    return [...allRootKeys];
  }
  return allRootKeys.filter(
    (_, index) => index % partitionCount === partitionIndex,
  );
}

// ── Merging partitioned results ─────────────────────────────────────────────

function compareMergedScores(
  a: SkillRecommendation,
  b: SkillRecommendation,
): number {
  if (b.score !== a.score) {
    return b.score - a.score;
  }
  return a.skill.key.localeCompare(b.skill.key);
}

/**
 * Reassemble the per-partition results into one result. Deterministic given
 * the same partials: an autoResolved partial short-circuits with no actions.
 * Otherwise only live partials contribute candidates, which are deduped by
 * skill key and sorted by survival safety and score with a key tiebreak.
 * Quality ratings are recomputed over the merged range. The merged status is
 * live when candidates remain, or blocked otherwise; targetsMet is independent.
 */
export function mergePartitionedResults(
  partials: readonly SearchResult[],
): SearchResult {
  if (partials.length === 1) {
    return partials[0];
  }

  // Resolution describes the shared root, never a candidate to execute.
  const resolved = partials.find(
    (partial) => partial.status === 'autoResolved',
  );
  if (resolved) {
    return { ...resolved, recommendation: null, alternativeSkills: [] };
  }

  const pooled = new Map<string, SkillRecommendation>();
  const sourcePartials = new Map<SkillRecommendation, SearchResult>();
  for (const partial of partials) {
    if (partial.status !== 'live') continue;
    const candidates = [
      ...(partial.recommendation ? [partial.recommendation] : []),
      ...partial.alternativeSkills,
    ];
    for (const candidate of candidates) {
      const existing = pooled.get(candidate.skill.key);
      if (!existing || compareMergedScores(candidate, existing) < 0) {
        pooled.set(candidate.skill.key, candidate);
        sourcePartials.set(candidate, partial);
      }
    }
  }

  // es5 target: collect via forEach instead of spreading the Map iterator.
  const pooledCandidates: SkillRecommendation[] = [];
  pooled.forEach((candidate) => pooledCandidates.push(candidate));
  const merged = orderRecommendationsBySafety(
    pooledCandidates,
    compareMergedScores,
    (candidate) => candidate.yieldsToSafeAlternative === true,
  );
  recomputeQualityRatings(merged);
  const probes = partials.flatMap(
    (partial) => partial.searchMetrics?.finishProbe ?? [],
  );
  promoteBestFinisher(
    merged,
    Math.max(0, ...probes.map(({ tieWindow }) => tieWindow)),
  );
  const winningPartial =
    merged.length > 0 ? sourcePartials.get(merged[0]) : undefined;

  const anyCandidates = merged.length > 0;
  const nodesExplored = partials.reduce(
    (sum, partial) => sum + (partial.searchMetrics?.nodesExplored ?? 0),
    0,
  );
  const cacheHits = partials.reduce(
    (sum, partial) => sum + (partial.searchMetrics?.cacheHits ?? 0),
    0,
  );
  const crossStepHits = partials.reduce(
    (sum, partial) => sum + (partial.searchMetrics?.crossStepHits ?? 0),
    0,
  );
  const referencePartial = winningPartial ?? partials[0];
  // Rotation and final-state projections describe the partition's own top
  // move; drop them when merging promoted one of its alternatives instead.
  const rotationPartial =
    winningPartial && winningPartial.recommendation === merged[0]
      ? winningPartial
      : undefined;

  const livePartials = partials.filter((partial) => partial.status === 'live');
  const depthSource = livePartials.length > 0 ? livePartials : partials;
  const commonDepth =
    depthSource.length > 0
      ? Math.min(
          ...depthSource.map(
            (partial) => partial.searchMetrics?.depthReached ?? 0,
          ),
        )
      : 0;

  return {
    status: anyCandidates ? 'live' : 'blocked',
    recommendation: merged[0] ?? null,
    alternativeSkills: merged.slice(1),
    isTerminal:
      !anyCandidates && partials.every((partial) => partial.isTerminal),
    targetsMet: partials.some((partial) => partial.targetsMet),
    outcomeProjection: referencePartial?.outcomeProjection,
    blockedReasons: anyCandidates
      ? undefined
      : referencePartial?.blockedReasons,
    optimalRotation: rotationPartial?.optimalRotation,
    optimalRotationLabels: rotationPartial?.optimalRotationLabels,
    expectedFinalState: rotationPartial?.expectedFinalState,
    searchMetrics: {
      nodesExplored,
      cacheHits,
      crossStepHits: crossStepHits > 0 ? crossStepHits : undefined,
      timeTakenMs: Math.max(
        ...partials.map((partial) => partial.searchMetrics?.timeTakenMs ?? 0),
      ),
      depthReached: commonDepth,
      finishProbe:
        probes.length > 0
          ? probes.reduce((a, b) => (a.width <= b.width ? a : b))
          : undefined,
    },
  };
}
