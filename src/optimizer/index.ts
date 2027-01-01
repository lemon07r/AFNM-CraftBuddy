/**
 * CraftBuddy - Optimizer Module Exports
 *
 * This module provides crafting optimization algorithms that work with
 * values read from the game API (not hardcoded defaults).
 *
 * Now includes game-accurate mechanics based on CraftingStuff source code.
 */

export {
  CraftingState,
  BuffType,
  createStateFromGame,
  buildScalingVariables,
  cloneHarmonyData,
} from './state';
export type {
  CraftingStateData,
  TrackedBuff,
  CreateStateOptions,
} from './state';

export {
  DEFAULT_SKILLS,
  DEFAULT_CONFIG,
  applySkill,
  canApplySkill,
  getAvailableSkills,
  getGrantedBuffs,
  techniqueDisplayName,
  calculateSkillGains,
  isTerminalState,
  getEffectiveQiCost,
  getEffectiveStabilityCost,
  getBlockedSkillReasons,
  getConditionEffectsForConfig,
  getBuffDiscordantConditions,
  setNativeCanUseActionProvider,
} from './skills';
export { explainPlayRules } from './playRules';
export type { PlayRules, PlayRuleNotice } from './playRules';
export type {
  SkillDefinition,
  SkillGains,
  OptimizerConfig,
  SkillMastery,
  SkillBlockedReason,
  NativeCanUseActionContext,
  NativeCanUseActionProvider,
} from './skills';

export {
  findBestSkill,
  greedySearch,
  lookaheadSearch,
  normalizeForecastConditionQueue,
  setConditionTransitionProvider,
  VISIBLE_CONDITION_QUEUE_LENGTH,
} from './search';
export type {
  SkillRecommendation,
  SearchResult,
  CraftingConditionType,
  SearchConfig,
  ConditionTransitionProvider,
  OutcomeBarStatus,
  OutcomeProjection,
  SetupForHint,
} from './search';

// Conjunctive outcome evaluator: the single authority on band
// thresholds, tier requirements and the auto-finish predicate. Presentation and
// runtime code must consume these instead of recomputing any of them.
export {
  deriveOutcomeBands,
  buildOutcomeBands,
  classifyOutcome,
  bandThreshold,
  tierForBands,
  tierRank,
  willAutoFinish,
  BAND_GROWTH_RATIO,
  OUTCOME_TIER_ORDER,
  TIER_REQUIREMENTS,
} from './outcome';
export type {
  OutcomeTier,
  OutcomeBands,
  OutcomeBandParams,
  OutcomeClassification,
  TierRequirement,
} from './outcome';

// Harmony system exports
export {
  processHarmonyEffect,
  initHarmonyData,
  resolveReturningCycleData,
  RETURNED_PRECISION,
  getHarmonyStatModifiers,
  getHarmonyCostMultipliers,
  clampForgeHeat,
  getForgeRecommendedTechniqueTypes,
  INSCRIBED_PATTERN_BLOCK,
} from './harmony';
export type {
  BarChangeEvent,
  HarmonyEffectResult,
  HarmonyStatModifiers,
  HarmonyProcessContext,
  HarmonyCostMultipliers,
} from './harmony';

// Harmony registry: static per-harmony data
export {
  HARMONY_TYPES,
  FORMLESS_HARMONY,
  DEFAULT_STARTING_HARMONY,
  BODY_FORGING_STARTING_HARMONY,
  isHarmonyType,
  normalizeHarmonyType,
  getHarmonyDefinition,
  getComplexityMultiplier,
  applyComplexityMultiplier,
  removeComplexityMultiplier,
  resolveStartingHarmony,
} from './harmonyRegistry';
export type { HarmonyDefinition } from './harmonyRegistry';

// Native-runtime variables. Exported so `src/modContent/*` never reaches past
// this facade.
export { buildCanonicalNativeVariables } from './nativeVariables';

// Cross-step transposition cache: one instance per search backend, scoped by
// the caller's craft/config signature.
export { CrossStepSearchCache } from './crossStepCache';
export type { TranspositionCache } from './crossStepCache';

// Worker-pool search backend: wire format, root partitioning, merge, and the
// worker/client protocol messages. The mod layer talks to these through
// `src/modContent/searchBackendClient.ts`.
export {
  mergePartitionedResults,
  partitionRootSkillKeys,
  reviveSearchInput,
  runSearchBackendInput,
  serializeSearchInput,
} from './searchBackend';
export type {
  PlainSearchInput,
  SearchBackendInput,
  SearchWorkerRequest,
  SearchWorkerResponse,
} from './searchBackend';

// Game-accurate type exports
export {
  evaluateScaling,
  calculateExpectedCritMultiplier,
  DEFAULT_CRIT_CONVERSION,
  getConditionEffects,
  getBonusAndChance,
  parseRecipeConditionEffects,
  EXPONENTIAL_SCALING_FACTOR,
} from './gameTypes';
export type {
  CraftingCondition,
  CritConversion,
  TechniqueType,
  RecipeConditionEffectType,
  HarmonyType,
  HarmonyData,
  ForgeWorksData,
  AlchemicalArtsData,
  InscribedPatternsData,
  ResonanceData,
  EnhancingEchoData,
  EccentricDecreeData,
  CaptivatingCadenceData,
  Scaling,
  ScalingVariables,
  ConditionEffect,
  TechniqueDefinition,
  TechniqueEffect,
  TechniqueMastery,
  BuffDefinition,
  BuffEffect,
  ActiveBuff,
} from './gameTypes';
