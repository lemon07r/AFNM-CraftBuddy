/** Pure settings and score-context signatures used by recommendation caching. */
import type {
  CraftingState,
  OptimizerConfig,
  SearchConfig,
} from '../optimizer';
import type { CraftBuddySettings } from '../settings';
import { playRulesSignature } from '../settings/playRules';
import { serializeCanonicalValue } from './craftStateSignature';

export type LastSearchSettings = Pick<
  CraftBuddySettings,
  | 'lookaheadDepth'
  | 'searchTimeBudgetMs'
  | 'searchMaxNodes'
  | 'searchBeamWidth'
  | 'searchGoalPriorityBias'
  | 'overcraftAmbition'
  | 'perfectionBandGoal'
  | 'completionBandCeiling'
> & { playRules: string };

export function snapshotSearchSettings(
  settings: CraftBuddySettings,
): LastSearchSettings {
  return {
    lookaheadDepth: settings.lookaheadDepth,
    searchTimeBudgetMs: settings.searchTimeBudgetMs,
    searchMaxNodes: settings.searchMaxNodes,
    searchBeamWidth: settings.searchBeamWidth,
    searchGoalPriorityBias: settings.searchGoalPriorityBias,
    overcraftAmbition: settings.overcraftAmbition,
    perfectionBandGoal: settings.perfectionBandGoal,
    completionBandCeiling: settings.completionBandCeiling,
    playRules: playRulesSignature(settings),
  };
}

export function areSearchSettingsStale(
  settings: CraftBuddySettings,
  previous: LastSearchSettings | null,
): boolean {
  if (!previous) return false;
  const current = snapshotSearchSettings(settings);
  return (Object.keys(current) as (keyof LastSearchSettings)[]).some(
    (key) => current[key] !== previous[key],
  );
}

/** The line behind the last recommendation and the state it was made for. */
export interface CraftPlan {
  stateKey: string;
  moves: readonly string[];
}

export function craftPlanStateKey(state: CraftingState): string {
  return `${state.getCacheKey()}:${state.completion}:${state.perfection}`;
}

/**
 * What is left of the plan: all of it until the craft state has moved on. Call
 * it on every turn, so a turn whose search never finished still uses up a move.
 */
export function continueCraftPlan(
  plan: CraftPlan | null,
  state: CraftingState,
): CraftPlan | null {
  const stateKey = craftPlanStateKey(state);
  if (!plan || plan.stateKey === stateKey) return plan;
  return { stateKey, moves: plan.moves.slice(1) };
}

/** Budget fields change exploration, not the meaning of a cached score. */
export function buildCrossStepCacheScope(
  config: OptimizerConfig,
  targetCompletion: number,
  targetPerfection: number,
  searchConfig: Pick<
    SearchConfig,
    | 'goalPriorityBias'
    | 'overcraftAmbition'
    | 'perfectionBandGoal'
    | 'completionBandCeiling'
    | 'beamWidth'
    | 'conditionDiscordance'
  >,
): string {
  return serializeCanonicalValue({
    targets: [targetCompletion, targetPerfection],
    caps: [config.maxCompletion ?? null, config.maxPerfection ?? null],
    stats: [
      config.maxQi,
      config.maxStability,
      config.maxToxicity ?? 0,
      config.minStability ?? 0,
      config.baseIntensity,
      config.baseControl,
      config.defaultBuffMultiplier,
      config.baseCompletionBoost ?? 0,
      config.basePerfectionBoost ?? 0,
      config.baseStabilityBoost ?? 0,
      config.baseQiBoost ?? 0,
      config.resistance ?? 0,
      config.charismaMultiplier ?? 1,
      config.critConversion?.perExcessChance ?? null,
      config.critConversion?.perExcessOvercrit ?? null,
    ],
    flags: [
      config.isSublimeCraft === true,
      config.trainingMode === true,
      config.targetMultiplier ?? null,
      config.conditionEffectType ?? null,
      config.conditionEffectsData ?? null,
      config.recipeConditionName ?? null,
      config.craftingType ?? null,
      config.pillsPerRound ?? null,
    ],
    // Every simulated field (gates, success, toxicity, effects) shapes scores;
    // only the raw game payload and display assets are left out.
    roster: (config.skills ?? [])
      .map(({ nativeTechnique: _native, icon: _icon, ...skill }) => skill)
      .sort((a, b) => a.key.localeCompare(b.key)),
    rules: [
      [...(config.playRules?.openerKeys ?? [])].sort(),
      [...(config.playRules?.upkeepBuffKeys ?? [])].sort(),
    ],
    scoring: [
      searchConfig.goalPriorityBias,
      searchConfig.overcraftAmbition !== false,
      searchConfig.perfectionBandGoal,
      searchConfig.completionBandCeiling,
      searchConfig.beamWidth ?? null,
      searchConfig.conditionDiscordance ?? 0,
    ],
  });
}
