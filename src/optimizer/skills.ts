/**
 * CraftBuddy - Skill Definitions and Application
 *
 * Game-accurate skill application logic based on CraftingStuff source.
 * Handles technique effects, buff interactions, and expected value calculations.
 */

import { CraftingState, BuffType } from './state';
import { combineCostStat, costMultiplier, floorCost } from './costStats';
import { safeFloor, safeAdd, safeMultiply } from '../utils/largeNumbers';
import {
  TechniqueEffect,
  Scaling,
  BuffDefinition,
  BuffEffect,
  CraftingTechniqueCondition,
  ConditionEvaluation,
  CraftingCondition,
  TechniqueType,
  RecipeConditionEffectType,
  ConditionEffect,
  HarmonyType,
  ScalingVariables,
  calculateExpectedCritMultiplier,
  type CritConversion,
  setCritConversion,
  getConditionEffects,
  getBonusAndChance,
  evaluateScaling,
  evalExpression,
  CraftingBuffTrigger,
  CraftingEffectInterceptor,
} from './gameTypes';
import {
  processHarmonyEffect,
  RETURNED_PRECISION,
  getHarmonyStatModifiers,
  getHarmonyCostMultipliers,
  BarChangeEvent,
} from './harmony';
import {
  collectDerivedNativeVariableAliases,
  applyDerivedNativeVariableAliases,
  buildCanonicalNativeVariables,
  buildCraftContextVariables,
  clearBuffScalingVariables,
  injectBuffScalingVariables,
} from './nativeVariables';
import { normalizeIdentifier } from './nameNormalization';
import {
  StabilityProjection,
  type ActionSurvivabilityFloor,
  type SurvivalConditionedStability,
} from './stability';
export type { ActionSurvivabilityFloor } from './stability';
import {
  applyGainBoost,
  prepareNumericApplication,
} from './numericApplications';

/**
 * Simplified skill definition for optimizer.
 * Can be constructed from game's TechniqueDefinition or manually defined.
 */
export interface SkillDefinition {
  /**
   * Internal technique name, and the identity every key and lookup derives from.
   *
   * Not necessarily what the player sees: 0.7.6 renamed False Fusion to "Strive
   * for Completion" purely through `displayName`, leaving `name` as
   * `` `False Fusion` ``. Use `displayName ?? name` for anything user-facing.
   */
  name: string;
  /**
   * Player-facing label from the runtime's `displayName`, when it differs.
   *
   * Present only when the game supplies one; UI must fall back to `name`.
   */
  displayName?: string;
  key: string;
  qiCost: number;
  stabilityCost: number;
  /** Base success chance for this technique (0-1). If omitted, treated as 1. */
  successChance?: number;
  baseCompletionGain: number;
  basePerfectionGain: number;
  stabilityGain: number;
  /** Max stability change from this skill (negative = loss, positive = gain) */
  maxStabilityChange: number;
  buffType: BuffType;
  buffDuration: number;
  /** Buff multiplier value (e.g., 1.4 for 40% boost) - read from game buff data */
  buffMultiplier: number;
  type: TechniqueType;
  /** Icon/image path for the skill (from game's CraftingTechnique.icon) */
  icon?: string;
  /** Distinguishes real technique actions from quick-access items. */
  actionKind?: 'skill' | 'item';
  /** Optional raw game technique payload for native availability prechecks. */
  nativeTechnique?: unknown;
  /** Whether this skill scales with control */
  scalesWithControl?: boolean;
  /** Whether this skill scales with intensity */
  scalesWithIntensity?: boolean;
  /** Special skill that converts buffs to gains */
  isDisciplinedTouch?: boolean;
  /** Whether this skill prevents the normal max stability decay of 1 per turn */
  preventsMaxStabilityDecay?: boolean;
  /** Toxicity cost for alchemy crafting */
  toxicityCost?: number;
  dropletCost?: number;
  noQiCost?: boolean;
  /** Toxicity cleanse amount (for cleanse skills) */
  toxicityCleanse?: number;
  /** Cooldown in turns after use */
  cooldown?: number;
  /** Mastery bonuses applied to this skill */
  mastery?: SkillMastery;
  /** Raw mastery entries from game data (used for conditional mastery checks). */
  masteryEntries?: Array<Record<string, any>>;
  /** Required crafting condition to use this skill */
  conditionRequirement?: CraftingCondition | string;
  /** Requires a specific stack-based buff to be present (does not consume it) */
  buffRequirement?: { buffName: string; amount: number };
  /** Consumes a specific stack-based buff when used (can also scale gains per stack) */
  buffCost?: { buffName: string; amount?: number; consumeAll?: boolean };
  /** Whether this skill restores Qi (for tracking Qi recovery skills) */
  restoresQi?: boolean;
  /** Amount of Qi restored */
  qiRestore?: number;
  /** Whether this skill restores max stability to the craft's maximum */
  restoresMaxStabilityToFull?: boolean;
  /** Items can be consumed without advancing the turn. */
  consumesTurn?: boolean;
  /** Optional item identifier for inventory tracking. */
  itemName?: string;
  /** Distinguishes pill vs reagent items (pill-created buffs get buffType: 'Pill'). */
  itemKind?: 'pill' | 'reagent';
  /** True for reagents that are only usable on step 0. */
  reagentOnlyAtStepZero?: boolean;
  /** True when the technique is only usable on step 0 (e.g. Serpent's Foundation). */
  firstActionOnly?: boolean;
  /** Strict lower bound on stability (`state.stability > minStability`). */
  minStability?: number;
  /** Blocked when any createBuff effect targets a buff already at maxStacks. */
  disableAtMaxStacks?: boolean;

  /**
   * Full technique effects from game data (optional).
   * If provided, these are used for accurate gain calculations.
   */
  effects?: TechniqueEffect[];

  /**
   * Full buff definition for buff-granting skills (optional).
   * Used for accurate buff stat calculations.
   */
  grantedBuff?: BuffDefinition;
}

/**
 * Normalize condition string to canonical CraftingCondition type.
 * Handles various game/UI representations.
 */
function normalizeCondition(
  condition: string | undefined,
): CraftingCondition | undefined {
  if (!condition) return undefined;
  const c = String(condition).toLowerCase();
  // Accept both the canonical enum keys and common label/synonym variants.
  switch (c) {
    case 'neutral':
    case 'balanced':
      return 'neutral';
    case 'positive':
    case 'harmonious':
      return 'positive';
    case 'negative':
    case 'resistant':
      return 'negative';
    case 'verypositive':
    case 'brilliant':
    case 'excellent':
      return 'veryPositive';
    case 'verynegative':
    case 'corrupted':
      return 'veryNegative';
    default:
      // Try exact match for already-canonical values
      if (
        [
          'neutral',
          'positive',
          'negative',
          'veryPositive',
          'veryNegative',
        ].includes(condition)
      ) {
        return condition as CraftingCondition;
      }
      return undefined;
  }
}

/**
 * Mastery bonuses that modify skill effectiveness.
 * Read from CraftingTechnique.mastery array.
 */
export interface SkillMastery {
  /** Percentage bonus to control scaling (e.g., 0.1 = +10%) */
  controlBonus?: number;
  /** Percentage bonus to intensity scaling (e.g., 0.1 = +10%) */
  intensityBonus?: number;
  /** Flat reduction to qi cost */
  poolCostReduction?: number;
  /** Flat reduction to stability cost */
  stabilityCostReduction?: number;
  /** Bonus to success chance */
  successChanceBonus?: number;
  /** Bonus to crit chance */
  critChanceBonus?: number;
  /** Bonus to crit multiplier */
  critMultiplierBonus?: number;
}

interface MasteryUpgradeRule {
  additive: number;
  multiplier: number;
}

type MasteryUpgradeMap = Record<string, MasteryUpgradeRule>;

/**
 * Field names the runtime's crafting upgrade-mastery applier is allowed to
 * rewrite. `applyUpgradeMasteries` walks the action tree and only touches
 * `amount`, `value` and `cooldown` on the object carrying the matching
 * `upgradeKey`; every other numeric field is left alone.
 */
const UPGRADEABLE_NUMERIC_FIELDS = ['amount', 'value', 'cooldown'] as const;

interface ResolvedMasteryBonuses {
  bonuses: SkillMastery;
  upgrades: MasteryUpgradeMap;
}

const EMPTY_MASTERY_UPGRADES: MasteryUpgradeMap = Object.freeze({});

function hasMasteryUpgrades(upgrades: MasteryUpgradeMap): boolean {
  return Object.keys(upgrades).length > 0;
}

function applyMasteryUpgradesToScaling(
  scaling: Scaling | undefined,
  upgrades: MasteryUpgradeMap,
): Scaling | undefined {
  if (!scaling || !hasMasteryUpgrades(upgrades)) {
    return scaling;
  }

  const visited = new WeakMap<object, unknown>();
  const applyRecursively = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') {
      return value;
    }

    const cached = visited.get(value as object);
    if (cached !== undefined) {
      return cached;
    }

    if (Array.isArray(value)) {
      let arrayChanged = false;
      const upgradedArray = value.map((entry) => {
        const upgradedEntry = applyRecursively(entry);
        if (upgradedEntry !== entry) {
          arrayChanged = true;
        }
        return upgradedEntry;
      });
      const arrayResult = arrayChanged ? upgradedArray : value;
      visited.set(value as object, arrayResult);
      return arrayResult;
    }

    const source = value as Record<string, unknown>;
    const clone: Record<string, unknown> = {};
    visited.set(value as object, clone);

    let changed = false;
    for (const [key, child] of Object.entries(source)) {
      const upgradedChild = applyRecursively(child);
      clone[key] = upgradedChild;
      if (upgradedChild !== child) {
        changed = true;
      }
    }

    const upgradeKey = String(source.upgradeKey || '').trim();
    const rule = upgradeKey ? upgrades[upgradeKey] : undefined;
    if (rule) {
      for (const key of UPGRADEABLE_NUMERIC_FIELDS) {
        const child = clone[key];
        if (typeof child !== 'number' || !Number.isFinite(child)) {
          continue;
        }
        const upgradedNumber = (child + rule.additive) * rule.multiplier;
        if (upgradedNumber !== child) {
          clone[key] = upgradedNumber;
          changed = true;
        }
      }
    }

    const objectResult = changed ? clone : source;
    visited.set(value as object, objectResult);
    return objectResult;
  };

  return applyRecursively(scaling) as Scaling;
}

function evaluateScalingWithMasteryUpgrades(
  scaling: Scaling | undefined,
  upgrades: MasteryUpgradeMap,
  variables: ScalingVariables,
  defaultValue: number,
  skipRounding = false,
): number {
  return evaluateScaling(
    applyMasteryUpgradesToScaling(scaling, upgrades),
    variables,
    defaultValue,
    undefined,
    skipRounding,
  );
}

/**
 * One completion/perfection effect, in the order the runtime applies it.
 *
 * `amount` is the raw pre-crit, pre-expected-value contribution. The aggregate
 * `SkillGains.completion` / `.perfection` already carry crit and success-chance
 * weighting, so callers rebuilding per-application bar values distribute the
 * aggregate proportionally across these raw amounts rather than using them
 * directly - that keeps the reconstructed running values summing exactly to the
 * figures the simulator commits to.
 */
export interface BarContribution {
  readonly bar: 'completion' | 'perfection';
  readonly amount: number;
}

/**
 * The label to show the player for a technique.
 *
 * 0.7.6 renamed False Fusion to "Strive for Completion" through `displayName`
 * alone - the internal `name` is unchanged - so every user-facing surface must
 * resolve the label through here rather than reading `name` directly. Keys and
 * lookups keep using `name`.
 */
export function techniqueDisplayName(
  skill: Pick<SkillDefinition, 'name' | 'displayName'>,
): string {
  const display = skill.displayName?.trim();
  return display && display.length > 0 ? display : skill.name;
}

/**
 * Whether per-application bar ordering needs to be recorded at all.
 *
 * Eccentric Decree is the only harmony that scores per bar change, so recording
 * the ordering for anything else would allocate on every node of the search for
 * data nobody reads.
 */
function needsBarContributions(config: OptimizerConfig): boolean {
  return (
    config.isSublimeCraft === true && config.craftingType === 'eccentricDecree'
  );
}

/**
 * Rescale raw per-effect contributions onto the aggregate expected-value gains.
 *
 * `calculateSkillGains` records raw amounts but returns crit- and
 * success-weighted totals, so the raw list is normalized here: each bar's
 * contributions are scaled by `actual / rawSum`, which preserves both the
 * ordering and the exact total. A zero raw sum implies a zero total, so the
 * scale collapses to 0 rather than dividing by zero.
 */
function scaleBarContributions(
  contributions: readonly BarContribution[],
  actualCompletion: number,
  actualPerfection: number,
): BarContribution[] {
  let rawCompletion = 0;
  let rawPerfection = 0;
  for (const contribution of contributions) {
    if (contribution.bar === 'completion') {
      rawCompletion += contribution.amount;
    } else {
      rawPerfection += contribution.amount;
    }
  }
  const completionScale =
    rawCompletion !== 0 ? actualCompletion / rawCompletion : 0;
  const perfectionScale =
    rawPerfection !== 0 ? actualPerfection / rawPerfection : 0;
  return contributions.map((contribution) => ({
    bar: contribution.bar,
    amount:
      contribution.bar === 'completion'
        ? contribution.amount * completionScale
        : contribution.amount * perfectionScale,
  }));
}

/**
 * Stand-in contributions for gain paths that expose no per-effect breakdown.
 *
 * Disciplined Touch and the legacy scalar summary both bypass the effect tree, so
 * they report only aggregate gains. Emitting one synthetic application per moved
 * bar - completion first, matching the runtime's effect ordering - keeps the event
 * list complete. Dropping them instead would hide the technique's own movement
 * whenever a buff contributed events, and mis-attribute the bar values the
 * Eccentric Decree fold reads.
 *
 * With no buff events this is equivalent to the single end-of-turn delta, but it
 * additionally models a focus flip landing between the two applications.
 */
function synthesizeBarContributions(
  completion: number,
  perfection: number,
): BarContribution[] {
  const synthesized: BarContribution[] = [];
  if (completion !== 0) {
    synthesized.push({ bar: 'completion', amount: completion });
  }
  if (perfection !== 0) {
    synthesized.push({ bar: 'perfection', amount: perfection });
  }
  return synthesized;
}

/**
 * Replay ordered bar contributions into the running values after each one.
 *
 * Mirrors what 0.7.6 sees inside `applyCompletion` / `applyPerfection`: the hook
 * observes the bars as they stand immediately after that single application.
 */
function buildBarChangeEvents(
  startCompletion: number,
  startPerfection: number,
  ordered: readonly BarContribution[],
): BarChangeEvent[] {
  let completion = startCompletion;
  let perfection = startPerfection;
  const events: BarChangeEvent[] = [];
  for (const contribution of ordered) {
    if (contribution.bar === 'completion') {
      completion += contribution.amount;
    } else {
      perfection += contribution.amount;
    }
    events.push({ bar: contribution.bar, completion, perfection });
  }
  return events;
}

export interface SkillGains {
  completion: number;
  perfection: number;
  stability: number;
  toxicityCleanse?: number;
  /**
   * Ordered per-effect bar contributions, present only on the effect-tree path.
   *
   * Eccentric Decree scores per bar application in 0.7.6, so `processTurn` needs
   * the ordering; every other harmony ignores it.
   */
  barContributions?: readonly BarContribution[];
}

const appliedSurvivabilityFloors = new WeakMap<
  CraftingState,
  ActionSurvivabilityFloor
>();
const appliedSurvivalConditionedStability = new WeakMap<
  CraftingState,
  SurvivalConditionedStability
>();
const masteryStabilityProjections = new WeakMap<
  CraftingState,
  StabilityProjection
>();

const appliedActionSuccessChances = new WeakMap<CraftingState, number>();

const appliedActionInputs = new WeakMap<
  CraftingState,
  {
    state: CraftingState;
    skill: SkillDefinition;
    config: OptimizerConfig;
    conditionEffects: ConditionEffect[];
    currentCondition?: string;
    successChance?: number;
  }
>();

export function getAppliedActionSuccessChance(
  appliedState: CraftingState | undefined,
): number | undefined {
  return appliedState
    ? appliedActionSuccessChances.get(appliedState)
    : undefined;
}

export interface SkillGainOptions {
  successChance?: number;
  /** Already-resolved payment, including mastery-phase overrides. */
  stabilityCost?: number;
  /**
   * Include expected-value random factors (crit/success) in predicted gains.
   * Disable for tooltip-parity "immediate" gain previews.
   */
  includeExpectedValue?: boolean;
  /**
   * Condition in force while the action resolves. It selects the runtime
   * `Condition__<label>` flag (Balanced when omitted, as in `applySkill`).
   */
  currentCondition?: string;
  /**
   * Internal search fast path: caller already verified `canApplySkill` via
   * `getAvailableSkills` for the exact same `(state, config, currentCondition)`.
   */
  skipCanApplyCheck?: boolean;
}

export interface OptimizerConfig {
  maxQi: number;
  maxStability: number;
  /** Optional hard completion cap for this craft (game max completion). */
  maxCompletion?: number;
  /** Optional hard perfection cap for this craft (game max perfection). */
  maxPerfection?: number;
  baseIntensity: number;
  baseControl: number;
  minStability: number;
  skills: SkillDefinition[];
  /** Default buff multiplier if not specified per-skill (e.g., 1.4 for 40%) */
  defaultBuffMultiplier: number;
  /** Maximum item usages per turn (mirrors pillsPerRound in game vars). */
  pillsPerRound?: number;
  /** Max toxicity for alchemy crafting (0 for non-alchemy) */
  maxToxicity?: number;
  /** Crafting type: forge, alchemical, inscription, resonance */
  craftingType?: HarmonyType;
  /**
   * Recipe condition effect type (affects which stat conditions modify).
   * Used as fallback when conditionEffectsData is not available.
   */
  conditionEffectType?: RecipeConditionEffectType;
  /**
   * Actual condition effects data from the game's RecipeConditionEffect object.
   * When present, used directly instead of the hardcoded fallback table.
   */
  conditionEffectsData?: Record<CraftingCondition, ConditionEffect[]>;
  /**
   * Whether this is sublime/harmony crafting mode.
   * Sublime crafting allows exceeding normal target limits.
   */
  isSublimeCraft?: boolean;
  /**
   * Target multiplier for sublime crafting.
   * Default: 1.0 (normal), 2.0 (sublime), higher for equipment.
   */
  targetMultiplier?: number;
  /**
   * Target completion for completion bonus calculation.
   */
  targetCompletion?: number;
  /**
   * Target perfection value.
   */
  targetPerfection?: number;
  /**
   * Whether this is a training craft (no real consequences on failure).
   * When true, optimizer uses more aggressive strategies with lower stability margins.
   */
  trainingMode?: boolean;
  /** Base crafting boost stats & multipliers extracted from entity / entity.stats. */
  baseCompletionBoost?: number;
  basePerfectionBoost?: number;
  baseStabilityBoost?: number;
  baseQiBoost?: number;
  resistance?: number;
  charismaMultiplier?: number;
  /** Active recipe condition archetype name (for Recipe_Condition__* flag). */
  recipeConditionName?: string;
  /** Live crit conversion rates; the 0.7.27 defaults apply when absent. */
  critConversion?: CritConversion;
  /** Player limits on planning; absent when none are set. */
  playRules?: import('./playRules').PlayRules;
}

/**
 * Default skill definitions based on the Python optimizer config.
 * These can be overridden with actual game data at runtime.
 *
 * Note: baseCompletionGain and basePerfectionGain are MULTIPLIERS, not raw values.
 * The actual gain is calculated as: multiplier * stat (intensity or control).
 * For example: Simple Fusion with multiplier 1.0 and intensity 12 gives 1.0 * 12 = 12 completion.
 */
export const DEFAULT_SKILLS: SkillDefinition[] = [
  {
    name: 'Simple Fusion',
    key: 'simple_fusion',
    qiCost: 0,
    stabilityCost: 10,
    baseCompletionGain: 1.0, // Multiplier: 1.0 * intensity
    basePerfectionGain: 0,
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1.0,
    type: 'fusion',
    scalesWithIntensity: true,
    preventsMaxStabilityDecay: false,
  },
  {
    name: 'Energised Fusion',
    key: 'energised_fusion',
    qiCost: 10,
    stabilityCost: 10,
    baseCompletionGain: 1.8, // Multiplier: 1.8 * intensity (matches game data)
    basePerfectionGain: 0,
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1.0,
    type: 'fusion',
    scalesWithIntensity: true,
    preventsMaxStabilityDecay: false,
  },
  {
    name: 'Cycling Fusion',
    key: 'cycling_fusion',
    qiCost: 10,
    stabilityCost: 10,
    baseCompletionGain: 0.75, // Multiplier: 0.75 * intensity (matches game data)
    basePerfectionGain: 0,
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.CONTROL,
    buffDuration: 2,
    buffMultiplier: 1.4,
    type: 'fusion',
    scalesWithIntensity: true,
    preventsMaxStabilityDecay: false,
  },
  {
    name: 'Disciplined Touch',
    key: 'disciplined_touch',
    qiCost: 10,
    stabilityCost: 10,
    baseCompletionGain: 0.5, // Multiplier for completion (matches game data)
    basePerfectionGain: 0.5, // Multiplier for perfection (matches game data)
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1.0,
    type: 'fusion',
    scalesWithIntensity: true,
    isDisciplinedTouch: true,
    preventsMaxStabilityDecay: false,
  },
  {
    name: 'Cycling Refine',
    key: 'cycling_refine',
    qiCost: 10,
    stabilityCost: 10,
    baseCompletionGain: 0,
    basePerfectionGain: 0.75, // Multiplier: 0.75 * control (matches game data)
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.INTENSITY,
    buffDuration: 2,
    buffMultiplier: 1.4,
    type: 'refine',
    scalesWithControl: true,
    preventsMaxStabilityDecay: false,
  },
  {
    name: 'Simple Refine',
    key: 'simple_refine',
    qiCost: 18,
    stabilityCost: 10,
    baseCompletionGain: 0,
    basePerfectionGain: 1.0, // Multiplier: 1.0 * control
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1.0,
    type: 'refine',
    scalesWithControl: true,
    preventsMaxStabilityDecay: false,
  },
  {
    name: 'Stabilize',
    key: 'stabilize',
    qiCost: 10,
    stabilityCost: 0,
    baseCompletionGain: 0,
    basePerfectionGain: 0,
    stabilityGain: 20, // Flat value, not a multiplier
    maxStabilityChange: 0,
    buffType: BuffType.NONE,
    buffDuration: 0,
    buffMultiplier: 1.0,
    type: 'stabilize',
    preventsMaxStabilityDecay: true,
  },
];

/**
 * Default optimizer configuration
 */
export const DEFAULT_CONFIG: OptimizerConfig = {
  maxQi: 194,
  maxStability: 60,
  baseIntensity: 12,
  baseControl: 16,
  // The game allows using skills until stability reaches 0.
  // Keep this at 0 to avoid incorrectly showing "No Valid Actions" at low stability.
  minStability: 0,
  skills: DEFAULT_SKILLS,
  defaultBuffMultiplier: 1.4,
  pillsPerRound: 1,
};

export interface NativeCanUseActionContext {
  state: CraftingState;
  skill: SkillDefinition;
  currentCondition?: string;
  conditionEffects: ConditionEffect[];
  maxToxicity: number;
  minStability: number;
  pillsPerRound: number;
  effectiveQiCost: number;
  variables: Record<string, number>;
}

export type NativeCanUseActionProvider = (
  context: NativeCanUseActionContext,
) => boolean | undefined;

let activeNativeCanUseActionProvider: NativeCanUseActionProvider | undefined;
let warnedNativeCanUseActionFailure = false;

export function setNativeCanUseActionProvider(
  provider: NativeCanUseActionProvider | undefined,
): void {
  activeNativeCanUseActionProvider = provider;
  warnedNativeCanUseActionFailure = false;
}

function normalizeBuffName(name: string | undefined): string {
  return normalizeIdentifier(name);
}

/**
 * Seed a freshly created buff's internal state from the definition's
 * `initialState` eqns (0.7.7+). The runtime evaluates them against the
 * crafting variables at creation time; unknown symbols resolve to 0.
 */
function seedBuffInternalState(
  definition: BuffDefinition | undefined,
  variables: ScalingVariables | undefined,
): Record<string, number> | undefined {
  const initialState = definition?.initialState;
  if (!initialState) {
    return undefined;
  }
  const seeded: Record<string, number> = {};
  for (const [stateKey, eqn] of Object.entries(initialState)) {
    if (!stateKey || typeof eqn !== 'string') {
      continue;
    }
    // Unknown symbols resolve to 0 in the expression scope, so a missing
    // variable set simply zeroes every reference.
    const value = evalExpression(eqn, variables ?? ({} as ScalingVariables));
    seeded[stateKey] = Number.isFinite(value) ? value : 0;
  }
  return Object.keys(seeded).length > 0 ? seeded : undefined;
}

/**
 * 0.7.8 Illume Crucible seal: while any held buff carries
 * `sealedMaxStability`, max stability decays every action regardless of
 * `noMaxStabilityLoss` and no effect can restore it (runtime `E7o`/`D7o`).
 */
function hasSealedMaxStabilityBuff(
  buffs: ReadonlyMap<string, { definition?: BuffDefinition }>,
): boolean {
  return Array.from(buffs.values()).some(
    (buff) => buff.definition?.sealedMaxStability === true,
  );
}

type NormalizedInterceptor = CraftingEffectInterceptor & {
  legacyPreventionLimit?: number;
};

/** Normalize old replay-only prevention into the 0.7.20 resource pipeline. */
function getCraftingEffectInterceptors(
  definition: BuffDefinition | undefined,
): readonly NormalizedInterceptor[] {
  const native = definition?.craftingEffectInterceptors ?? [];
  const legacy = definition?.stabilityLossPrevention;
  if (!legacy) return native;
  return [
    ...native,
    {
      legacyPreventionLimit: legacy.uses,
      scope: 'resource',
      appliesTo: ['stability'],
      trigger: {
        kind: 'condition',
        condition: 'amount < 0 && preventedStabilityLosses < preventionLimit',
      },
      modifier: { kind: 'multiply', value: 0 },
      effects: [
        {
          kind: 'setState',
          key: 'preventedStabilityLosses',
          mode: 'add',
          value: { value: 1 },
        },
      ],
    },
  ];
}

/** Whether any held buff intercepts numeric applications in either scope. */
function hasEffectInterceptors(buffs: ActiveBuffMap): boolean {
  return Array.from(buffs.values()).some(
    (buff) => getCraftingEffectInterceptors(buff.definition).length,
  );
}

/** Runtime OC: snapshot order, live owners, first matching interceptor per buff. */
function interceptCraftingAmount(
  buffs: ActiveBuffMap,
  kind: string,
  amount: number,
  callScope: 'technique' | 'resource',
  state: CraftingState,
  variables: ScalingVariables,
  certain: boolean,
  techniqueType: TechniqueType | undefined,
  execute: (effect: BuffEffect, key: string, scope: ScalingVariables) => void,
  guards: Set<string>,
  progress?: LiveProgress,
): number {
  if (amount === 0) return amount;
  for (const [key] of Array.from(buffs.entries())) {
    if (amount === 0) break;
    const owner = buffs.get(key);
    if (!owner) continue;
    const interceptors = getCraftingEffectInterceptors(owner.definition);
    for (let i = 0; i < interceptors.length; i++) {
      const interceptor = interceptors[i];
      const guard = `${owner.name}:${i}`;
      if (
        (owner.stacks <= 0 &&
          interceptor.legacyPreventionLimit === undefined) ||
        guards.has(guard) ||
        (interceptor.scope ?? 'technique') !== callScope ||
        !interceptor.appliesTo.some((value) => value === kind) ||
        (interceptor.techniqueTypes &&
          (!techniqueType ||
            !interceptor.techniqueTypes.includes(techniqueType)))
      )
        continue;
      const scope: ScalingVariables = {
        ...variables,
        ...owner.definition?.additionalVariables,
        ...owner.internalState,
        amount,
        stacks: owner.stacks,
        ...(interceptor.legacyPreventionLimit === undefined
          ? undefined
          : {
              preventionLimit: interceptor.legacyPreventionLimit,
              preventedStabilityLosses:
                owner.internalState?.preventedStabilityLosses ?? 0,
            }),
      };
      const trigger = progress
        ? evaluateLiveProgressCondition(
            interceptor.trigger,
            state,
            scope,
            owner.stacks,
            progress,
          )
        : evaluateEffectCondition(
            interceptor.trigger,
            state,
            scope,
            owner.stacks,
          );
      // Never spend an integer use on an EV application: skip the entire
      // stateful interceptor unless both application and trigger are certain.
      if (
        !trigger.met ||
        trigger.probability !== 1 ||
        (!certain && interceptor.effects?.length)
      )
        continue;
      const originalAmount = amount;
      const multiplier = interceptor.modifier.value;
      amount = Math.floor(
        amount *
          (typeof multiplier === 'number'
            ? multiplier
            : evaluateScaling(multiplier, scope, 0, undefined, true)),
      );
      guards.add(guard);
      try {
        for (const effect of interceptor.effects ?? []) {
          // Runtime E4i re-reads the owner's state and stacks before each
          // effect, so later conditions see earlier setState/stack changes.
          const live = buffs.get(key) ?? owner;
          const reactionScope: ScalingVariables = {
            ...scope,
            ...live.definition?.additionalVariables,
            ...live.internalState,
            stacks: live.stacks,
            amount,
            originalAmount,
          };
          const condition = progress
            ? evaluateLiveProgressCondition(
                effect.condition,
                state,
                reactionScope,
                live.stacks,
                progress,
              )
            : evaluateEffectCondition(
                effect.condition,
                state,
                reactionScope,
                live.stacks,
              );
          if (condition.met && condition.probability === 1)
            execute({ ...effect, condition: undefined }, key, reactionScope);
        }
      } finally {
        guards.delete(guard);
      }
      break;
    }
  }
  return amount;
}

function appliedStabilityAmount(
  amount: number,
  variables: ScalingVariables,
): number {
  // Price each loss before resource-scope interception.
  return amount < 0
    ? -floorCost(
        -amount *
          costMultiplier(
            variables.stabilityCostReduction,
            variables.stabilityCostPenalty,
          ),
      )
    : amount;
}

/**
 * Whether any held buff carries 0.7.7+ triggered effects (the runtime `_6`
 * dispatcher). Gates per-application trigger bookkeeping so crafts without
 * trigger buffs allocate nothing extra.
 */
function hasTriggeredEffectBuffs(
  buffs: ReadonlyMap<string, { definition?: BuffDefinition }>,
): boolean {
  const entries = buffs.values();
  for (let entry = entries.next(); !entry.done; entry = entries.next()) {
    if (entry.value.definition?.triggeredEffects?.length) return true;
  }
  return false;
}

const CRIT_STAT_KEYS = [
  'critchance',
  'critmultiplier',
  'overcrit',
  'overcritCapBonus',
  'refinementCritChance',
] as const;
type CritStatKey = (typeof CRIT_STAT_KEYS)[number];
const critStatKeys: ReadonlySet<string> = new Set(CRIT_STAT_KEYS);
const localCritStats = new WeakMap<
  BuffDefinition,
  Array<[CritStatKey, Scaling]> | null
>();
const buffEffectsReadCritCache = new WeakMap<BuffDefinition, boolean>();

function buffDefinitionMayReadCrit(
  definition: BuffDefinition | undefined,
): boolean {
  if (!definition) return false;
  const cached = buffEffectsReadCritCache.get(definition);
  if (cached !== undefined) return cached;
  const scanEffects = (effects: BuffEffect[] | undefined): boolean => {
    if (!effects) return false;
    for (const effect of effects) {
      if (!effect) continue;
      if (effect.kind === 'completion' || effect.kind === 'perfection') {
        return true;
      }
      if (
        effect.condition?.kind === 'condition' &&
        /crit/i.test(effect.condition.condition)
      ) {
        return true;
      }
      const scalings = [effect.amount, effect.stacks, effect.value];
      for (const s of scalings) {
        if (!s) continue;
        if (
          (s.stat && critStatKeys.has(s.stat)) ||
          (s.scaling && critStatKeys.has(s.scaling)) ||
          (s.eqn && /crit/i.test(s.eqn)) ||
          (s.additiveEqn && /crit/i.test(s.additiveEqn))
        ) {
          return true;
        }
      }
    }
    return false;
  };
  const result =
    scanEffects(definition.effects) ||
    scanEffects(definition.onFusion) ||
    scanEffects(definition.onRefine) ||
    scanEffects(definition.onStabilize) ||
    scanEffects(definition.onSupport);
  buffEffectsReadCritCache.set(definition, result);
  return result;
}

/** Constants and stack-only scalings need no entity frame. Unknown fields or
 * expressions retain the full fold, including all of its live dependencies. */
function isStackOnlyCritScaling(scaling: Scaling): boolean {
  return Object.keys(scaling).every(
    (key) =>
      key === 'value' ||
      key === 'upgradeKey' ||
      (key === 'scaling' && scaling.scaling === 'stacks') ||
      (key === 'max' && !!scaling.max && isStackOnlyCritScaling(scaling.max)) ||
      (key === 'scalingMax' &&
        !!scaling.scalingMax &&
        isStackOnlyCritScaling(scaling.scalingMax)),
  );
}

function getLocalCritStats(
  definition: BuffDefinition,
): Array<[CritStatKey, Scaling]> | null {
  const cached = localCritStats.get(definition);
  if (cached !== undefined) return cached;
  const entries: Array<[CritStatKey, Scaling]> = [];
  const name = normalizeBuffName(definition.name);
  if (
    name !== COMPLETION_BONUS_BUFF_KEY &&
    name !== 'inscription' &&
    name !== 'captivating_cadence' &&
    name !== 'captivating_cadence_chain'
  ) {
    for (const key of CRIT_STAT_KEYS) {
      const scaling = definition.stats?.[key];
      if (!scaling) continue;
      if (!definition.name || !isStackOnlyCritScaling(scaling)) {
        localCritStats.set(definition, null);
        return null;
      }
      entries.push([key, scaling]);
    }
  }
  localCritStats.set(definition, entries);
  return entries;
}

/**
 * 0.7.7+ Uncontrollable Flames (Flame of Discordance): the strongest
 * `discordantConditions` value across held buffs, 0 when none. The runtime
 * reads it off the entity's buffs when rolling the next condition.
 */
export function getBuffDiscordantConditions(
  buffs: ReadonlyMap<string, { definition?: BuffDefinition }>,
): number {
  let discordance = 0;
  for (const buff of Array.from(buffs.values())) {
    const value = buff.definition?.discordantConditions;
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value > discordance
    ) {
      discordance = value;
    }
  }
  return discordance;
}

/**
 * Runtime `O7o`: how much of a bar a single gain application moved through,
 * measured in the 1.3x-inflated threshold tiers
 * (`(tier(after) - tier(before)) * 100`). True Bifang Flame stores
 * `floor(percentGained)` blaze per `completionGained` trigger.
 */
function computeTriggerPercentGained(
  gain: number,
  barAfter: number,
  barMax: number,
): number {
  if (gain <= 0 || barMax <= 0) {
    return 0;
  }
  const before = getBonusAndChance(Math.max(0, barAfter - gain), barMax);
  const after = getBonusAndChance(Math.max(0, barAfter), barMax);
  return (
    (after.guaranteed +
      after.bonusChance -
      (before.guaranteed + before.bonusChance)) *
    100
  );
}

const DERIVED_HARMONY_BUFF_NAMES: Partial<
  Record<HarmonyType, readonly string[]>
> = {
  forge: ['heat'],
  resonance: ['resonance'],
  eccentricDecree: ['decree_focus'],
  alchemical: ['reaction'],
};

/** Strip live harmony buffs only while their replacing model is available. */
function isDerivedHarmonyBuff(
  state: CraftingState,
  config: OptimizerConfig | undefined,
  buffKey: string,
  tracked: { name: string; stacks: number; definition?: BuffDefinition },
): boolean {
  const type = config?.craftingType;
  const data = state.harmonyData;
  if (!type || !data) return false;
  const active =
    (type === 'forge' && data.forgeWorks) ||
    (type === 'resonance' && data.resonance) ||
    (type === 'eccentricDecree' && data.eccentricDecree) ||
    (type === 'alchemical' &&
      data.additionalData?.alchemicalReactionModifiers !== undefined);
  if (!active) return false;
  const names = DERIVED_HARMONY_BUFF_NAMES[type] ?? [];
  const normalizedKey = normalizeBuffName(buffKey);
  if (
    names.includes(normalizedKey) ||
    (type === 'forge' && normalizedKey.startsWith('heat_('))
  ) {
    return true;
  }
  if (tracked.name && tracked.name !== buffKey) {
    const normalizedName = normalizeBuffName(tracked.name);
    if (
      names.includes(normalizedName) ||
      (type === 'forge' && normalizedName.startsWith('heat_('))
    ) {
      return true;
    }
  }
  return false;
}

/** Keep both stats and buff-count reads free of replaced live harmony buffs. */
function stripDerivedHarmonyBuffs(
  state: CraftingState,
  config: OptimizerConfig | undefined,
  buffs: ActiveBuffMap,
): ActiveBuffMap {
  if (
    !config?.craftingType ||
    !DERIVED_HARMONY_BUFF_NAMES[config.craftingType] ||
    !state.harmonyData
  ) {
    return buffs;
  }

  let stripped: ActiveBuffMap | undefined;
  buffs.forEach((tracked, buffKey) => {
    if (!isDerivedHarmonyBuff(state, config, buffKey, tracked)) {
      return;
    }

    if (!stripped) {
      stripped = new Map(buffs);
    }
    stripped.delete(buffKey);
  });

  return stripped ?? buffs;
}

function normalizeRuntimeCostPercentage(raw: number | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return 100;
  }
  // Runtime snapshots can encode neutral baseline as 0 while the
  // optimizer internally expects 100 for "no modification".
  if (parsed === 0) {
    return 100;
  }
  return parsed;
}

type ActiveBuffMap = Map<
  string,
  {
    name: string;
    stacks: number;
    definition?: BuffDefinition;
    internalState?: Record<string, number>;
  }
>;

/**
 * The crafting reducer stacks "Turbid Qi" on long crafts. After the step
 * counter is bumped it runs
 * `t.step++, t.step >= Tms && t.step % Ems === 0 && K8(Cms, 1, ...)`
 * with `Tms = 100` and `Ems = 3`, granting one stack of
 * `{ name: 'Turbid Qi', canStack: true, stats: { poolCostFlat: { value: 1, scaling: 'stacks' } } }`.
 */
export const TURBID_QI_FIRST_STEP = 100;
const TURBID_QI_STEP_INTERVAL = 3;
const TURBID_QI_BUFF_KEY = 'turbid_qi';

/**
 * Normalized key of the runtime's `Completion Bonus` buff. Its stats are
 * folded from `state.completionBonus` instead of the generic buff-stat path.
 */
const COMPLETION_BONUS_BUFF_KEY = 'completion_bonus';

function grantsTurbidQiStack(nextStep: number): boolean {
  return (
    Number.isFinite(nextStep) &&
    nextStep >= TURBID_QI_FIRST_STEP &&
    nextStep % TURBID_QI_STEP_INTERVAL === 0
  );
}

/**
 * Locate the tracked Turbid Qi buff. The reducer creates it directly instead of
 * through an action's `createBuff`, so the optimizer can only project it
 * forward when the live craft state already carries it with a definition.
 * Identify it by its runtime shape (`stats.poolCostFlat` scaling on `stacks`)
 * and fall back to the normalized buff name.
 */
function findTurbidQiBuffKey(buffs: ActiveBuffMap): string | undefined {
  let fallback: string | undefined;
  for (const [buffKey, tracked] of Array.from(buffs.entries())) {
    if (!tracked.definition) continue;
    if (tracked.definition.stats?.poolCostFlat?.scaling === 'stacks') {
      return buffKey;
    }
    if (normalizeBuffName(tracked.name || buffKey) === TURBID_QI_BUFF_KEY) {
      fallback = buffKey;
    }
  }
  return fallback;
}

const buffDefinitionLookupCache = new WeakMap<
  OptimizerConfig,
  Map<string, BuffDefinition>
>();

function getBuffDefinitionLookup(
  config: OptimizerConfig,
): Map<string, BuffDefinition> {
  const cached = buffDefinitionLookupCache.get(config);
  if (cached) {
    return cached;
  }

  const lookup = new Map<string, BuffDefinition>();
  const addDefinition = (definition: BuffDefinition | undefined): void => {
    if (!definition?.name) return;
    const key = normalizeBuffName(definition.name);
    if (!key || lookup.has(key)) return;
    lookup.set(key, definition);
  };

  for (const skill of config.skills || []) {
    addDefinition(skill.grantedBuff);
    for (const effect of skill.effects || []) {
      if (effect?.kind === 'createBuff') {
        addDefinition(effect.buff);
      }
    }
  }

  buffDefinitionLookupCache.set(config, lookup);
  return lookup;
}

/**
 * Per-state memo for `getResolvedActiveBuffs`.
 *
 * Resolution is pure in `(state, config)` and `CraftingState` is immutable
 * once constructed - the same invariant `getCacheKey()` already relies on.
 * Without this the forge path reallocates the stripped buff map on every call,
 * which also defeats the identity check the scaling-variable memo below uses.
 */
const resolvedActiveBuffsCache = new WeakMap<
  CraftingState,
  { config: OptimizerConfig | undefined; buffs: ActiveBuffMap }
>();

function getResolvedActiveBuffs(
  state: CraftingState,
  config: OptimizerConfig | undefined,
): ActiveBuffMap {
  if (!config || state.buffs.size === 0) {
    return state.buffs;
  }

  const cached = resolvedActiveBuffsCache.get(state);
  if (cached && cached.config === config) {
    return cached.buffs;
  }
  const resolvedBuffs = resolveActiveBuffs(state, config);
  resolvedActiveBuffsCache.set(state, { config, buffs: resolvedBuffs });
  return resolvedBuffs;
}

function resolveActiveBuffs(
  state: CraftingState,
  config: OptimizerConfig,
): ActiveBuffMap {
  let hasMissingDefinition = false;
  state.buffs.forEach((tracked) => {
    if (!tracked.definition) {
      hasMissingDefinition = true;
    }
  });
  if (!hasMissingDefinition) {
    return stripDerivedHarmonyBuffs(state, config, state.buffs);
  }

  const lookup = getBuffDefinitionLookup(config);
  if (lookup.size === 0) {
    return stripDerivedHarmonyBuffs(state, config, state.buffs);
  }

  let resolved: ActiveBuffMap | undefined;
  state.buffs.forEach((tracked, buffKey) => {
    if (tracked.definition) return;
    const normalizedName = normalizeBuffName(tracked.name || buffKey);
    const definition = lookup.get(normalizedName) || lookup.get(buffKey);
    if (!definition) return;
    if (!resolved) {
      resolved = new Map(state.buffs);
    }
    resolved.set(buffKey, {
      ...tracked,
      definition,
    });
  });

  return stripDerivedHarmonyBuffs(state, config, resolved ?? state.buffs);
}

interface ProgressBonusInfo {
  guaranteed: number;
  bonusChance: number;
}

/**
 * Build the runtime's progress-percentage scaling variables.
 *
 * The runtime writes them in camelCase only:
 *   vars.completionPercentage = Math.floor((c.guaranteed + c.bonusChance) * 100)
 *   vars.perfectionPercentage = Math.floor((l.guaranteed + l.bonusChance) * 100)
 * where `c`/`l` come from getBonusAndChance. CraftBuddy used to emit only the
 * lowercase spellings, so game-authored expressions referencing the camelCase
 * names resolved to 0. The lowercase spellings are kept as aliases so existing
 * CraftBuddy-side consumers keep working.
 */
function buildProgressPercentageVariables(
  completionInfo: ProgressBonusInfo,
  perfectionInfo: ProgressBonusInfo,
): Record<string, number> {
  const completionPercentage = Math.max(
    0,
    Math.floor((completionInfo.guaranteed + completionInfo.bonusChance) * 100),
  );
  const perfectionPercentage = Math.max(
    0,
    Math.floor((perfectionInfo.guaranteed + perfectionInfo.bonusChance) * 100),
  );

  return {
    completionPercentage,
    perfectionPercentage,
    completionpercentage: completionPercentage,
    perfectionpercentage: perfectionPercentage,
  };
}

function buildNativeAvailabilityVariables(
  state: CraftingState,
  maxToxicity: number,
  pillsPerRound: number,
): Record<string, number> {
  const seededVariables: Record<string, number> = {};
  if (state.nativeVariables) {
    for (const [key, value] of Object.entries(state.nativeVariables)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        seededVariables[key] = value;
      }
    }
  }

  const maxPool = Number.isFinite(seededVariables.maxpool)
    ? Math.max(1, seededVariables.maxpool)
    : Math.max(1, state.qi);
  const derivedMaxToxicity =
    maxToxicity > 0
      ? maxToxicity
      : Number.isFinite(seededVariables.maxtoxicity)
        ? Math.max(1, seededVariables.maxtoxicity)
        : Math.max(1, state.maxToxicity);
  const maxCompletion =
    typeof seededVariables.maxcompletion === 'number' &&
    Number.isFinite(seededVariables.maxcompletion)
      ? Math.max(0, seededVariables.maxcompletion)
      : 0;
  const maxPerfection =
    typeof seededVariables.maxperfection === 'number' &&
    Number.isFinite(seededVariables.maxperfection)
      ? Math.max(0, seededVariables.maxperfection)
      : 0;
  const completionInfo =
    maxCompletion > 0
      ? getBonusAndChance(state.completion, maxCompletion)
      : { guaranteed: 0, bonusChance: 0 };
  const perfectionInfo =
    maxPerfection > 0
      ? getBonusAndChance(state.perfection, maxPerfection)
      : { guaranteed: 0, bonusChance: 0 };

  const variables: Record<string, number> = {
    ...seededVariables,
    itemEffectiveness: state.itemEffectiveness,
    pool: state.qi,
    qiDroplets: state.qiDroplets,
    maxqiDroplets: state.maxQiDroplets,
    qiCostReduction: state.qiCostReduction,
    qiCostPenalty: state.qiCostPenalty,
    stabilityCostReduction: state.stabilityCostReduction,
    stabilityCostPenalty: state.stabilityCostPenalty,
    maxpool: maxPool,
    completion: state.completion,
    perfection: state.perfection,
    ...buildProgressPercentageVariables(completionInfo, perfectionInfo),
    stability: state.stability,
    maxstability: state.maxStability,
    stabilitypenalty: state.stabilityPenalty,
    toxicity: state.toxicity,
    maxtoxicity: derivedMaxToxicity,
    consumedPills: state.consumedPillsThisTurn,
    consumedPillsThisTurn: state.consumedPillsThisTurn,
    pillsPerRound: Math.max(1, Math.floor(pillsPerRound || 1)),
    step: state.step,
  };

  applyDerivedNativeVariableAliases(variables, {
    buffs: state.buffs,
    harmonyData: state.harmonyData,
  });

  return variables;
}

function runNativeCanUseActionPrecheck(
  context: Omit<NativeCanUseActionContext, 'variables'>,
): boolean | undefined {
  if (!activeNativeCanUseActionProvider) {
    return undefined;
  }

  const variables = buildNativeAvailabilityVariables(
    context.state,
    context.maxToxicity,
    context.pillsPerRound,
  );

  try {
    return activeNativeCanUseActionProvider({
      ...context,
      variables,
    });
  } catch (error) {
    if (!warnedNativeCanUseActionFailure) {
      console.warn(
        '[CraftBuddy] Native canUseAction provider failed, using local fallback:',
        error,
      );
      warnedNativeCanUseActionFailure = true;
    }
  }

  return undefined;
}

function propagateNativeVariablesAfterAction(
  state: CraftingState,
  nextState: {
    qi: number;
    maxPool: number;
    completion: number;
    perfection: number;
    stability: number;
    maxStability: number;
    stabilityPenalty: number;
    toxicity: number;
    consumedPillsThisTurn: number;
    step: number;
  },
  nextBuffs: Map<
    string,
    { name: string; stacks: number; definition?: BuffDefinition }
  >,
  nextHarmonyData: CraftingState['harmonyData'],
  maxToxicity: number,
  pillsPerRound: number,
): Record<string, number> | undefined {
  if (!activeNativeCanUseActionProvider && !state.nativeVariables) {
    return undefined;
  }

  const variables = buildNativeAvailabilityVariables(
    state,
    maxToxicity,
    pillsPerRound,
  );

  variables.pool = nextState.qi;
  variables.maxpool = Math.max(1, nextState.maxPool);
  variables.completion = nextState.completion;
  variables.perfection = nextState.perfection;
  variables.stability = nextState.stability;
  variables.maxstability = nextState.maxStability;
  variables.stabilitypenalty = nextState.stabilityPenalty;
  variables.toxicity = nextState.toxicity;
  variables.consumedPills = nextState.consumedPillsThisTurn;
  variables.consumedPillsThisTurn = nextState.consumedPillsThisTurn;
  variables.pillsPerRound = Math.max(1, Math.floor(pillsPerRound || 1));
  variables.step = nextState.step;
  variables.maxtoxicity =
    maxToxicity > 0 ? maxToxicity : Math.max(1, state.maxToxicity);
  const nextCompletionTarget =
    typeof variables.maxcompletion === 'number' &&
    Number.isFinite(variables.maxcompletion)
      ? Math.max(0, variables.maxcompletion)
      : 0;
  const nextPerfectionTarget =
    typeof variables.maxperfection === 'number' &&
    Number.isFinite(variables.maxperfection)
      ? Math.max(0, variables.maxperfection)
      : 0;
  const nextCompletionInfo =
    nextCompletionTarget > 0
      ? getBonusAndChance(nextState.completion, nextCompletionTarget)
      : { guaranteed: 0, bonusChance: 0 };
  const nextPerfectionInfo =
    nextPerfectionTarget > 0
      ? getBonusAndChance(nextState.perfection, nextPerfectionTarget)
      : { guaranteed: 0, bonusChance: 0 };
  Object.assign(
    variables,
    buildProgressPercentageVariables(nextCompletionInfo, nextPerfectionInfo),
  );

  const keysToRefresh = new Set<string>();
  collectDerivedNativeVariableAliases({
    buffs: state.buffs,
    harmonyData: state.harmonyData,
  }).forEach((key) => {
    keysToRefresh.add(key);
  });
  collectDerivedNativeVariableAliases({
    buffs: nextBuffs,
    harmonyData: nextHarmonyData,
  }).forEach((key) => {
    keysToRefresh.add(key);
  });
  keysToRefresh.forEach((key) => {
    if (key) {
      delete variables[key];
    }
  });

  applyDerivedNativeVariableAliases(variables, {
    buffs: nextBuffs,
    harmonyData: nextHarmonyData,
  });

  return buildCanonicalNativeVariables({
    nativeVariables: variables,
    buffs: nextBuffs,
    harmonyData: nextHarmonyData,
  });
}

/**
 * Per-state memo for the state-derived half of the scaling variables.
 *
 * Every candidate technique at a node asks for the same ~30 state fields,
 * buff-stack entries and derived aliases; only control, intensity and the two
 * crit scalars differ. Building that once per state instead of once per
 * technique was ~8% of search time on a Skyfall Bow replay.
 */
const techniqueScalingBaseCache = new WeakMap<
  CraftingState,
  {
    config: OptimizerConfig;
    activeBuffs: ActiveBuffMap;
    base: ScalingVariables;
  }
>();

function getTechniqueScalingBase(
  state: CraftingState,
  config: OptimizerConfig,
  activeBuffs: ActiveBuffMap,
): ScalingVariables {
  const cached = techniqueScalingBaseCache.get(state);
  if (
    cached &&
    cached.config === config &&
    cached.activeBuffs === activeBuffs
  ) {
    return cached.base;
  }
  const base = buildTechniqueScalingBase(state, config, activeBuffs);
  techniqueScalingBaseCache.set(state, { config, activeBuffs, base });
  return base;
}

interface ImmutableCritBuffSummary {
  nextActionId: number;
  hasCycle: boolean;
  needsOrderedBars: boolean;
  growth: number;
  hasMechanics: boolean;
}
const immutableCritBuffSummaries = new WeakMap<
  ActiveBuffMap,
  ImmutableCritBuffSummary
>();

/** Only state/resolved maps belong here, never a transition's mutable newBuffs.
 * Like the scaling caches, this relies on CraftingState immutability. */
function getImmutableCritBuffSummary(
  buffs: ActiveBuffMap,
): ImmutableCritBuffSummary {
  const cached = immutableCritBuffSummaries.get(buffs);
  if (cached) return cached;
  let id = 0;
  let hasCycle = false;
  let needsOrderedBars = false;
  let growth = 0;
  let hasMechanics = false;
  const entries = buffs.values();
  for (let entry = entries.next(); !entry.done; entry = entries.next()) {
    const buff = entry.value;
    id = Math.max(id, buff.internalState?.critActionId ?? 0);
    if (buff.definition?.critCycle || buff.definition?.overcritChainGrowth)
      hasMechanics = true;
    if (buff.stacks <= 0) continue;
    growth += buff.definition?.overcritChainGrowth ?? 0;
    if (buff.definition?.critCycle) hasCycle = true;
    if (
      buff.definition?.triggeredEffects?.some(
        (block) => block.trigger === 'crit',
      )
    )
      needsOrderedBars = true;
  }
  const summary = {
    nextActionId: id + 1,
    hasCycle,
    needsOrderedBars: hasCycle || needsOrderedBars,
    growth,
    hasMechanics,
  };
  immutableCritBuffSummaries.set(buffs, summary);
  return summary;
}

/** The runtime serial deduplicates N4i across every applier of one technique. */
function nextCritActionId(buffs: ActiveBuffMap): number {
  return getImmutableCritBuffSummary(buffs).nextActionId;
}

function needsOrderedCritBars(buffs: ActiveBuffMap): boolean {
  return getImmutableCritBuffSummary(buffs).needsOrderedBars;
}

const skillCreatesOrderedBuffCache = new WeakMap<SkillDefinition, boolean>();

/** Skill definitions are immutable, like the other definition-keyed caches. */
function skillCreatesOrderedBuff(skill: SkillDefinition): boolean {
  const cached = skillCreatesOrderedBuffCache.get(skill);
  if (cached !== undefined) return cached;
  const createsOrderedBuff =
    skill.effects?.some(
      (effect) =>
        effect.kind === 'createBuff' &&
        !!(
          effect.buff?.critCycle ||
          effect.buff?.overcritChainGrowth ||
          effect.buff?.triggeredEffects?.length
        ),
    ) ?? false;
  skillCreatesOrderedBuffCache.set(skill, createsOrderedBuff);
  return createsOrderedBuff;
}

/** Call only for a positive bar application. Replaces entries, never mutates a
 * tracked buff (previews pass their own map). Items have no action id. */
function barCritInputs(
  variables: Readonly<ScalingVariables>,
  buffs: ActiveBuffMap,
  actionId?: number,
): { chance: number; overcrit: number; growth: number } {
  let chance = variables.critchance;
  let overcrit = variables.overcrit;
  let growth = 0;
  const entries = buffs.entries();
  for (let entry = entries.next(); !entry.done; entry = entries.next()) {
    const [key, buff] = entry.value;
    if (buff.stacks <= 0) continue;
    growth += buff.definition?.overcritChainGrowth ?? 0;
    const cycle = buff.definition?.critCycle;
    if (!cycle || actionId === undefined) continue;
    let internal = buff.internalState ?? {};
    if (internal.critActionId !== actionId) {
      const remaining = (internal.actionsRemaining ?? cycle.interval) - 1;
      internal = {
        ...internal,
        critActionId: actionId,
        critCycleReady: +(remaining <= 0),
        actionsRemaining: remaining <= 0 ? cycle.interval : remaining,
      };
      buffs.set(key, { ...buff, internalState: internal });
    }
    if (internal.critCycleReady) {
      chance += cycle.critchance;
      overcrit += cycle.overcrit;
    }
  }
  return { chance, overcrit, growth };
}

function expectedBarCrit(
  variables: Readonly<ScalingVariables>,
  buffs: ActiveBuffMap,
  actionId?: number,
): number {
  const input = barCritInputs(variables, buffs, actionId);
  return calculateExpectedCritMultiplier(
    input.chance,
    variables.critmultiplier,
    input.overcrit,
    variables.overcritCapBonus,
    input.growth,
  );
}

/** Previews only need a private map when a cycle can actually write to it. */
function previewBarCrit(
  variables: Readonly<ScalingVariables>,
  buffs: ActiveBuffMap,
  actionId?: number,
): number {
  const summary = getImmutableCritBuffSummary(buffs);
  return summary.hasCycle
    ? expectedBarCrit(variables, new Map(buffs), actionId)
    : calculateExpectedCritMultiplier(
        variables.critchance,
        variables.critmultiplier,
        variables.overcrit,
        variables.overcritCapBonus,
        summary.growth,
      );
}

function buildTechniqueScalingVariables(
  state: CraftingState,
  config: OptimizerConfig,
  control: number,
  intensity: number,
  critChance: number,
  critMultiplier: number,
  activeBuffs: ActiveBuffMap = state.buffs,
): ScalingVariables {
  // Always hand back a fresh object: callers mutate their copy.
  return {
    ...getTechniqueScalingBase(state, config, activeBuffs),
    control,
    intensity,
    critchance: critChance,
    critmultiplier: critMultiplier,
  };
}

function buildTechniqueScalingBase(
  state: CraftingState,
  config: OptimizerConfig,
  activeBuffs: ActiveBuffMap,
): ScalingVariables {
  const completionTarget = Math.max(0, config.targetCompletion ?? 0);
  const perfectionTarget = Math.max(0, config.targetPerfection ?? 0);
  const completionInfo =
    completionTarget > 0
      ? getBonusAndChance(state.completion, completionTarget)
      : { guaranteed: 0, bonusChance: 0 };
  const perfectionInfo =
    perfectionTarget > 0
      ? getBonusAndChance(state.perfection, perfectionTarget)
      : { guaranteed: 0, bonusChance: 0 };
  const vars: ScalingVariables = {
    // Overwritten per technique by `buildTechniqueScalingVariables`.
    control: 0,
    intensity: 0,
    critchance: 0,
    critmultiplier: 0,
    overcrit: state.overcrit,
    overcritCapBonus: state.overcritCapBonus,
    refinementCritChance: state.refinementCritChance,
    pool: state.qi,
    qiDroplets: state.qiDroplets,
    maxqiDroplets: state.maxQiDroplets,
    qiCostReduction: state.qiCostReduction,
    qiCostPenalty: state.qiCostPenalty,
    stabilityCostReduction: state.stabilityCostReduction,
    stabilityCostPenalty: state.stabilityCostPenalty,
    maxpool: config.maxQi,
    toxicity: state.toxicity,
    maxtoxicity: state.maxToxicity,
    resistance: config.resistance ?? 0,
    charismaMultiplier: config.charismaMultiplier ?? 1,
    itemEffectiveness: state.itemEffectiveness,
    pillsPerRound: config.pillsPerRound || 1,
    poolCostFlat: Math.floor(state.poolCostFlat),
    poolCostPercentage: normalizeRuntimeCostPercentage(
      state.poolCostPercentage,
    ),
    stabilityCostPercentage: normalizeRuntimeCostPercentage(
      state.stabilityCostPercentage,
    ),
    successChanceBonus: state.successChanceBonus,
    stacks: 0,
    // 0.7.10 crafting boost stats. `perfectionBoost` combines base entity
    // perfectionBoost with Completion Bonus stacks (+10 per stack); the buff
    // itself is excluded from the generic stat fold below to avoid
    // double-counting.
    completionBoost: config.baseCompletionBoost ?? 0,
    perfectionBoost:
      (config.basePerfectionBoost ?? 0) + state.completionBonus * 10,
    stabilityBoost: config.baseStabilityBoost ?? 0,
    qiBoost: config.baseQiBoost ?? 0,
    completion: state.completion,
    perfection: state.perfection,
    ...buildProgressPercentageVariables(completionInfo, perfectionInfo),
    stability: state.stability,
    step: state.step,
    harmony: state.harmony,
    maxcompletion: completionTarget,
    maxperfection: perfectionTarget,
    maxstability: state.initialMaxStability,
    stabilitypenalty: state.stabilityPenalty,
  };

  injectBuffScalingVariables(activeBuffs, vars);

  applyDerivedNativeVariableAliases(vars, {
    harmonyData: state.harmonyData,
  });

  // V8 copies a compact object about 200 times faster than one its dynamic keys
  // pushed into dictionary mode, and copying is what makes it compact. Every
  // action scope descends from this frame, so never `delete` from one either.
  return { ...vars };
}

function isExcludedHarmonyFoldBuff(normalizedBuff: string): boolean {
  return (
    normalizedBuff === COMPLETION_BONUS_BUFF_KEY ||
    normalizedBuff === 'inscription' ||
    normalizedBuff === 'captivating_cadence' ||
    normalizedBuff === 'captivating_cadence_chain'
  );
}

function applyBuffStatContributions(
  state: CraftingState,
  vars: ScalingVariables,
  masteryUpgrades: MasteryUpgradeMap = EMPTY_MASTERY_UPGRADES,
  activeBuffs: ActiveBuffMap = state.buffs,
): ScalingVariables {
  let hasExplicitControlBuff = false;
  let hasExplicitIntensityBuff = false;
  let hasMaxPoolBuff = false;
  let hasBoostBuff = false;
  let hasSuccessChanceBonusBuff = false;
  activeBuffs.forEach((tracked, buffKey) => {
    const stats = tracked.definition?.stats;
    if (!stats) return;
    if (stats.control !== undefined) hasExplicitControlBuff = true;
    if (stats.intensity !== undefined) hasExplicitIntensityBuff = true;
    if (
      stats.maxpool !== undefined ||
      stats.completionBoost !== undefined ||
      stats.perfectionBoost !== undefined ||
      (tracked.stacks > 0 && stats.successChanceBonus !== undefined)
    ) {
      const normalized = normalizeBuffName(
        tracked.definition?.name || tracked.name || buffKey,
      );
      if (isExcludedHarmonyFoldBuff(normalized)) return;
      if (stats.maxpool !== undefined) hasMaxPoolBuff = true;
      if (
        stats.completionBoost !== undefined ||
        stats.perfectionBoost !== undefined
      ) {
        hasBoostBuff = true;
      }
      if (tracked.stacks > 0 && stats.successChanceBonus !== undefined) {
        hasSuccessChanceBonusBuff = true;
      }
    }
  });

  // Legacy scoring/sim fast path only. Expression-gated and definition-driven
  // buffs (False Fusion / Strive for Completion, Soulflame, etc.) contribute
  // through `activeBuffs` below — these turn counters must not double-apply.
  let control = vars.control;
  let intensity = vars.intensity;
  if (state.controlBuffTurns > 0 && !hasExplicitControlBuff) {
    control *= state.controlBuffMultiplier;
  }
  if (state.intensityBuffTurns > 0 && !hasExplicitIntensityBuff) {
    intensity *= state.intensityBuffMultiplier;
  }

  const adjustedVars: ScalingVariables = { ...vars, control, intensity };

  // Runtime `_Oo` pre-folds `maxpool` when evaluating completion/perfection
  // boosts (e.g. Singularity Dantian) and positive-stack `successChanceBonus`
  // when evaluating other stats (e.g. Nine Fates Flame IV).
  let foldedMaxPool = vars.maxpool;
  if (hasMaxPoolBuff && hasBoostBuff) {
    activeBuffs.forEach((tracked, buffKey) => {
      const scaling = tracked.definition?.stats?.maxpool;
      if (!scaling) return;
      const normalized = normalizeBuffName(
        tracked.definition?.name || tracked.name || buffKey,
      );
      if (isExcludedHarmonyFoldBuff(normalized)) return;
      const evalScope = isLiteralScaling(scaling)
        ? vars
        : {
            ...vars,
            ...tracked.definition?.additionalVariables,
            ...tracked.internalState,
            stacks: tracked.stacks,
          };
      foldedMaxPool += evaluateScalingWithMasteryUpgrades(
        scaling,
        masteryUpgrades,
        evalScope,
        0,
      );
    });
  }

  let foldedSuccessChanceBonus = vars.successChanceBonus;
  if (hasSuccessChanceBonusBuff) {
    activeBuffs.forEach((tracked, buffKey) => {
      if (tracked.stacks <= 0) return;
      const scaling = tracked.definition?.stats?.successChanceBonus;
      if (!scaling) return;
      const normalized = normalizeBuffName(
        tracked.definition?.name || tracked.name || buffKey,
      );
      if (isExcludedHarmonyFoldBuff(normalized)) return;
      const evalScope = isLiteralScaling(scaling)
        ? vars
        : { ...vars, ...tracked.internalState, stacks: tracked.stacks };
      foldedSuccessChanceBonus += evaluateScalingWithMasteryUpgrades(
        scaling,
        masteryUpgrades,
        evalScope,
        0,
      );
    });
  }

  activeBuffs.forEach((tracked, buffKey) => {
    const definition = tracked.definition;
    if (!definition?.stats) return;
    // Completion Bonus, Inscription, and Captivating Cadence buffs are simulated
    // through state-level tracking and getHarmonyStatModifiers; folding their raw
    // buff stats here would double-count their multipliers when attached to an
    // in-progress craft entity.
    const normalizedBuff = normalizeBuffName(
      definition.name || tracked.name || buffKey,
    );
    if (isExcludedHarmonyFoldBuff(normalizedBuff)) {
      return;
    }
    const entries = getBuffStatEntries(definition.stats);
    let hasNonLiteral = false;
    for (let i = 0; i < entries.length; i++) {
      const scaling = entries[i][1];
      if (scaling && !isLiteralScaling(scaling)) {
        hasNonLiteral = true;
        break;
      }
    }

    let evalVars: ScalingVariables | undefined;
    if (hasNonLiteral) {
      evalVars = {
        ...vars,
        ...definition.additionalVariables,
        ...tracked.internalState,
      };
      if (tracked.stacks > 0) {
        if (normalizedBuff) evalVars[normalizedBuff] = tracked.stacks;
        evalVars[buffKey] = tracked.stacks;
      }
      // 0.7.7+ buffs scale off trigger-written internal state (e.g. True Bifang
      // Flame's `scaling: 'blaze'`); the keys share the eqn namespace.
      if (tracked.internalState) {
        for (const [stateKey, stateValue] of Object.entries(
          tracked.internalState,
        )) {
          if (typeof stateValue === 'number' && Number.isFinite(stateValue)) {
            evalVars[stateKey] = stateValue;
          }
        }
      }
      evalVars.stacks = tracked.stacks;
    }

    for (let i = 0; i < entries.length; i++) {
      const [statKey, scaling] = entries[i];
      if (!scaling) continue;
      let scope = evalVars ?? vars;
      if (evalVars) {
        if (hasSuccessChanceBonusBuff && statKey !== 'successChanceBonus') {
          evalVars.successChanceBonus = foldedSuccessChanceBonus;
        } else if (hasSuccessChanceBonusBuff) {
          evalVars.successChanceBonus = vars.successChanceBonus;
        }
        if (
          hasMaxPoolBuff &&
          (statKey === 'completionBoost' || statKey === 'perfectionBoost')
        ) {
          evalVars.maxpool = foldedMaxPool;
        } else if (hasMaxPoolBuff) {
          evalVars.maxpool = vars.maxpool;
        }
      }
      const raw = evaluateScalingWithMasteryUpgrades(
        scaling,
        masteryUpgrades,
        scope,
        0,
      );
      if (evalVars) {
        if (hasSuccessChanceBonusBuff) {
          evalVars.successChanceBonus = vars.successChanceBonus;
        }
        if (hasMaxPoolBuff) {
          evalVars.maxpool = vars.maxpool;
        }
      }
      switch (statKey) {
        case 'qiCostReduction':
        case 'qiCostPenalty':
        case 'stabilityCostReduction':
        case 'stabilityCostPenalty':
          adjustedVars[statKey] = combineCostStat(
            statKey.endsWith('Reduction'),
            adjustedVars[statKey] ?? 0,
            raw,
          );
          break;
        case 'poolCostPercentage':
          adjustedVars.poolCostPercentage = Math.floor(
            (adjustedVars.poolCostPercentage / 100) * (raw / 100) * 100,
          );
          break;
        case 'stabilityCostPercentage':
          adjustedVars.stabilityCostPercentage = Math.floor(
            (adjustedVars.stabilityCostPercentage / 100) * (raw / 100) * 100,
          );
          break;
        default: {
          const currentValue = adjustedVars[statKey];
          if (
            typeof currentValue !== 'number' ||
            !Number.isFinite(currentValue)
          ) {
            break;
          }
          adjustedVars[statKey] = currentValue + raw;
          break;
        }
      }
    }
  });

  return adjustedVars;
}

const buffStatEntries = new WeakMap<
  NonNullable<BuffDefinition['stats']>,
  Array<[string, Scaling | undefined]>
>();
function getBuffStatEntries(
  stats: NonNullable<BuffDefinition['stats']>,
): Array<[string, Scaling | undefined]> {
  let entries = buffStatEntries.get(stats);
  if (!entries) {
    entries = Object.entries(stats);
    buffStatEntries.set(stats, entries);
  }
  return entries;
}

function buffsCanChangeMaxPool(activeBuffs: ActiveBuffMap): boolean {
  if (activeBuffs.has('maxpool')) return true;
  let changes = false;
  activeBuffs.forEach((buff) => {
    if (buff.definition?.stats?.maxpool !== undefined) changes = true;
  });
  return changes;
}

const buffedTechniqueVariablesCache = new WeakMap<
  CraftingState,
  {
    config: OptimizerConfig;
    buffs: ActiveBuffMap;
    upgrades: MasteryUpgradeMap;
    variables: ScalingVariables;
  }
>();

function getBuffedTechniqueVariables(
  state: CraftingState,
  config: OptimizerConfig,
  activeBuffs: ActiveBuffMap,
  upgrades: MasteryUpgradeMap = EMPTY_MASTERY_UPGRADES,
): ScalingVariables {
  const key = hasMasteryUpgrades(upgrades) ? upgrades : EMPTY_MASTERY_UPGRADES;
  const cached = buffedTechniqueVariablesCache.get(state);
  if (
    cached?.config === config &&
    cached.buffs === activeBuffs &&
    cached.upgrades === key
  ) {
    return cached.variables;
  }
  const base = buildTechniqueScalingVariables(
    state,
    config,
    config.baseControl,
    config.baseIntensity,
    state.critChance,
    state.critMultiplier,
    activeBuffs,
  );
  const variables = applyBuffStatContributions(state, base, key, activeBuffs);
  // Callers only read this state-derived frame; action/condition scopes copy it.
  buffedTechniqueVariablesCache.set(state, {
    config,
    buffs: activeBuffs,
    upgrades: key,
    variables,
  });
  return variables;
}

function getEffectiveMaxPool(
  state: CraftingState,
  config: OptimizerConfig,
  activeBuffs: ActiveBuffMap = getResolvedActiveBuffs(state, config),
): number {
  if (!buffsCanChangeMaxPool(activeBuffs)) return Math.max(1, config.maxQi);
  const buffedVars = getBuffedTechniqueVariables(state, config, activeBuffs);

  return Math.max(
    1,
    Number.isFinite(buffedVars.maxpool) ? buffedVars.maxpool : config.maxQi,
  );
}

function applyConditionEffectsToVariables(
  vars: ScalingVariables,
  conditionEffects: ConditionEffect[],
): ScalingVariables {
  let control = vars.control;
  let intensity = vars.intensity;
  let successChanceBonus = vars.successChanceBonus;
  const channels: ScalingVariables = { ...vars };
  let poolCostPercentage = normalizeRuntimeCostPercentage(
    vars.poolCostPercentage,
  );
  let stabilityCostPercentage = normalizeRuntimeCostPercentage(
    vars.stabilityCostPercentage,
  );

  for (const effect of conditionEffects) {
    if (effect.kind === 'control' && effect.multiplier !== undefined) {
      control *= 1 + effect.multiplier;
    } else if (effect.kind === 'intensity' && effect.multiplier !== undefined) {
      intensity *= 1 + effect.multiplier;
    } else if (effect.kind === 'chance' && effect.bonus !== undefined) {
      successChanceBonus += effect.bonus;
    } else if (effect.kind === 'pool' && effect.multiplier !== undefined) {
      poolCostPercentage = Math.floor(poolCostPercentage * effect.multiplier);
      const key = effect.multiplier < 1 ? 'qiCostReduction' : 'qiCostPenalty';
      channels[key] = combineCostStat(
        effect.multiplier < 1,
        channels[key],
        Math.abs(1 - effect.multiplier) * 100,
      );
    } else if (effect.kind === 'stability' && effect.multiplier !== undefined) {
      stabilityCostPercentage = Math.floor(
        stabilityCostPercentage * effect.multiplier,
      );
      const key =
        effect.multiplier < 1
          ? 'stabilityCostReduction'
          : 'stabilityCostPenalty';
      channels[key] = combineCostStat(
        effect.multiplier < 1,
        channels[key],
        Math.abs(1 - effect.multiplier) * 100,
      );
    }
  }

  channels.control = control;
  channels.intensity = intensity;
  channels.successChanceBonus = successChanceBonus;
  channels.poolCostPercentage = poolCostPercentage;
  channels.stabilityCostPercentage = stabilityCostPercentage;
  return channels;
}

export function evaluateEffectCondition(
  condition: CraftingTechniqueCondition | undefined,
  state: CraftingState,
  variables: ScalingVariables,
  selfStacks: number,
  // Buff scopes read named counts from their frame, like the runtime's
  // `variables[buff.name]`: built when the buff starts executing, so its own
  // earlier effects stay invisible while earlier buffs' changes show.
  countBuffsFromVariables = false,
): ConditionEvaluation {
  if (!condition) {
    return { met: true, probability: 1 };
  }

  switch (condition.kind) {
    case 'buff': {
      const count =
        condition.buff === 'self'
          ? selfStacks
          : countBuffsFromVariables
            ? Math.max(0, variables[condition.buff?.name ?? ''] ?? 0)
            : Math.max(
                0,
                state.getBuffStacks(normalizeBuffName(condition.buff?.name)),
              );
      let met = false;
      if (condition.mode === 'more') {
        met = count >= condition.count;
      } else if (condition.mode === 'less') {
        met = count < condition.count;
      } else {
        met = count === condition.count;
      }
      return { met, probability: met ? 1 : 0 };
    }
    case 'pool': {
      const poolPct =
        variables.maxpool > 0 ? (variables.pool / variables.maxpool) * 100 : 0;
      const met =
        condition.mode === 'more'
          ? poolPct >= condition.percentage
          : poolPct < condition.percentage;
      return { met, probability: met ? 1 : 0 };
    }
    case 'perfection': {
      const maxPerf = Math.max(1, variables.maxperfection || 1);
      const perfPct = (variables.perfection / maxPerf) * 100;
      const met =
        condition.mode === 'more'
          ? perfPct >= condition.percentage
          : perfPct < condition.percentage;
      return { met, probability: met ? 1 : 0 };
    }
    case 'stability': {
      const maxStability = Math.max(1, variables.maxstability || 1);
      const stabilityPct = (variables.stability / maxStability) * 100;
      const met =
        condition.mode === 'more'
          ? stabilityPct >= condition.percentage
          : stabilityPct < condition.percentage;
      return { met, probability: met ? 1 : 0 };
    }
    case 'completion': {
      const maxCompletion = Math.max(1, variables.maxcompletion || 1);
      const completionPct = (variables.completion / maxCompletion) * 100;
      const met =
        condition.mode === 'more'
          ? completionPct >= condition.percentage
          : completionPct < condition.percentage;
      return { met, probability: met ? 1 : 0 };
    }
    case 'toxicity': {
      const maxTox = Math.max(1, variables.maxtoxicity || 1);
      const toxicityPct = (variables.toxicity / maxTox) * 100;
      const met =
        condition.mode === 'more'
          ? toxicityPct >= condition.percentage
          : toxicityPct < condition.percentage;
      return { met, probability: met ? 1 : 0 };
    }
    case 'condition': {
      const result = evalExpression(condition.condition, {
        ...variables,
        stacks: selfStacks,
        count: condition.count ?? 0,
      });
      const met = result > 0;
      return { met, probability: met ? 1 : 0 };
    }
    case 'chance': {
      const probability = Math.max(0, Math.min(1, condition.percentage / 100));
      return { met: probability > 0, probability };
    }
    default:
      return { met: true, probability: 1 };
  }
}

type LiveProgress = {
  completion: number;
  perfection: number;
  stability: number;
};

/** Runtime ZS reads these three percentage conditions from live progress,
 * not the variables snapshot used by pool conditions and expressions (§19). */
function evaluateLiveProgressCondition(
  condition: CraftingTechniqueCondition | undefined,
  state: CraftingState,
  variables: ScalingVariables,
  selfStacks: number,
  progress: LiveProgress,
): ConditionEvaluation {
  const kind = condition?.kind;
  if (
    condition &&
    (kind === 'stability' || kind === 'completion' || kind === 'perfection')
  ) {
    const denominator =
      kind === 'stability'
        ? state.initialMaxStability
        : variables[kind === 'completion' ? 'maxcompletion' : 'maxperfection'];
    const percentage = (progress[kind] / Math.max(1, denominator || 1)) * 100;
    const met =
      condition.mode === 'more'
        ? percentage >= condition.percentage
        : percentage < condition.percentage;
    return { met, probability: met ? 1 : 0 };
  }
  return evaluateEffectCondition(condition, state, variables, selfStacks);
}

/** Follow the successful technique branch before success weighting. Keep
 * scaling/expression variables frozen, and do not apply turn-cleanup caps. */
function advanceTechniqueProgress(
  progress: LiveProgress,
  effect: TechniqueEffect,
  variables: ScalingVariables,
  upgrades: MasteryUpgradeMap,
  probability: number,
  critFactor: number,
): void {
  const kind = effect.kind;
  if (kind !== 'stability' && kind !== 'completion' && kind !== 'perfection')
    return;
  let amount = evaluateScalingWithMasteryUpgrades(
    effect.amount,
    upgrades,
    variables,
    0,
  );
  if (kind !== 'stability' && amount < 0 && (effect.amount?.value ?? 0) > 0)
    amount = 0;
  if (kind !== 'stability' && amount > 0) amount *= critFactor;
  const boost =
    kind === 'stability'
      ? variables.stabilityBoost
      : kind === 'completion'
        ? variables.completionBoost
        : variables.perfectionBoost;
  progress[kind] +=
    (kind === 'stability'
      ? appliedStabilityAmount(applyGainBoost(amount, boost), variables)
      : applyGainBoost(amount, boost)) * probability;
}

function resolveMasteryBonuses(
  state: CraftingState,
  skill: SkillDefinition,
  variables: ScalingVariables,
): ResolvedMasteryBonuses {
  if (!skill.masteryEntries || skill.masteryEntries.length === 0) {
    return {
      bonuses: skill.mastery || {},
      upgrades: EMPTY_MASTERY_UPGRADES,
    };
  }

  const bonuses: SkillMastery = {
    controlBonus: 0,
    intensityBonus: 0,
    poolCostReduction: 0,
    stabilityCostReduction: 0,
    successChanceBonus: 0,
    critChanceBonus: 0,
    critMultiplierBonus: 0,
  };
  const upgrades: MasteryUpgradeMap = {};

  let controlMultiplier = 1 + (bonuses.controlBonus || 0);
  let intensityMultiplier = 1 + (bonuses.intensityBonus || 0);

  for (const mastery of skill.masteryEntries) {
    if (!mastery || typeof mastery !== 'object') continue;
    const conditionResult = evaluateEffectCondition(
      mastery.condition as CraftingTechniqueCondition | undefined,
      state,
      variables,
      0,
    );
    if (!conditionResult.met || conditionResult.probability <= 0) continue;
    const factor = conditionResult.probability;

    switch (mastery.kind) {
      // Runtime: `a.control *= 1 + c.percentage / 100` (multiplicative per entry).
      case 'control':
        controlMultiplier *=
          1 + (Number(mastery.percentage || 0) / 100) * factor;
        break;
      case 'intensity':
        intensityMultiplier *=
          1 + (Number(mastery.percentage || 0) / 100) * factor;
        break;
      // Runtime: `a.critchance += c.percentage` / `a.critmultiplier +=
      // c.percentage` - these stay raw percentage points, no division.
      case 'critchance':
        bonuses.critChanceBonus =
          (bonuses.critChanceBonus || 0) +
          Number(mastery.percentage || 0) * factor;
        break;
      case 'critmultiplier':
        bonuses.critMultiplierBonus =
          (bonuses.critMultiplierBonus || 0) +
          Number(mastery.percentage || 0) * factor;
        break;
      case 'upgrade': {
        const upgradeKey = String(mastery.upgradeKey || '').trim();
        if (!upgradeKey) break;

        const rawChange = Number(mastery.change || 0);
        if (!Number.isFinite(rawChange) || rawChange === 0) break;

        const existing = upgrades[upgradeKey] || { additive: 0, multiplier: 1 };
        if (mastery.shouldMultiply) {
          // Runtime: `e[i] = a + a * r.change`, i.e. a relative increase of
          // `change` (0.15 -> 1.15x), not an absolute `a * change`.
          const multiplier = 1 + rawChange;
          if (Number.isFinite(multiplier) && multiplier !== 0) {
            existing.multiplier *= multiplier;
          }
        } else {
          existing.additive += rawChange;
        }
        upgrades[upgradeKey] = existing;
        break;
      }
    }
  }

  bonuses.controlBonus = controlMultiplier - 1;
  bonuses.intensityBonus = intensityMultiplier - 1;

  return {
    bonuses,
    upgrades,
  };
}

function buildPreMasteryActionVariables(
  state: CraftingState,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  harmonyMods: ReturnType<typeof getHarmonyStatModifiers>,
  masteryUpgrades: MasteryUpgradeMap = EMPTY_MASTERY_UPGRADES,
): ScalingVariables {
  const activeBuffs = getResolvedActiveBuffs(state, config);
  const withBuffs = getBuffedTechniqueVariables(
    state,
    config,
    activeBuffs,
    masteryUpgrades,
  );
  // i9r adds harmony against the same pre-buff base and folds cost reductions
  // through p7r before applying conditions.
  // Keep the memoized buffed frame immutable.
  const withHarmony =
    harmonyMods.controlMultiplier === 1 &&
    harmonyMods.intensityMultiplier === 1 &&
    harmonyMods.qiCostReduction === 0 &&
    harmonyMods.stabilityCostReduction === 0
      ? withBuffs
      : {
          ...withBuffs,
          control:
            withBuffs.control +
            (harmonyMods.controlMultiplier - 1) * config.baseControl,
          intensity:
            withBuffs.intensity +
            (harmonyMods.intensityMultiplier - 1) * config.baseIntensity,
          qiCostReduction:
            harmonyMods.qiCostReduction !== 0
              ? combineCostStat(
                  true,
                  withBuffs.qiCostReduction,
                  harmonyMods.qiCostReduction,
                )
              : withBuffs.qiCostReduction,
          stabilityCostReduction:
            harmonyMods.stabilityCostReduction !== 0
              ? combineCostStat(
                  true,
                  withBuffs.stabilityCostReduction,
                  harmonyMods.stabilityCostReduction,
                )
              : withBuffs.stabilityCostReduction,
        };
  const withConditions = applyConditionEffectsToVariables(
    withHarmony,
    conditionEffects,
  );

  // Crit/success remain additive.
  withConditions.critchance += harmonyMods.critChanceBonus;
  withConditions.successChanceBonus += harmonyMods.successChanceBonus;
  return withConditions;
}

export interface EffectiveActionCosts {
  qiCost: number;
  stabilityCost: number;
  requiredPostStability: number;
  stabilityOutcomes?: Array<{ cost: number; probability: number }>;
}

interface ActionEvaluationFrame {
  readonly preMasteryVariables: Readonly<ScalingVariables>;
  readonly variables: Readonly<ScalingVariables>;
  readonly mastery: Readonly<ResolvedMasteryBonuses>;
}

function gainContextVariables(
  options: Pick<SkillGainOptions, 'currentCondition'>,
  config: OptimizerConfig,
): Readonly<Record<string, number>> {
  return buildCraftContextVariables(
    normalizeCondition(options.currentCondition),
    config.craftingType,
    config.recipeConditionName,
  );
}

function withContextVariables(
  variables: ScalingVariables,
  contextVariables: Readonly<Record<string, number>> | undefined,
): ScalingVariables {
  return contextVariables ? { ...variables, ...contextVariables } : variables;
}

const preMasteryFrameCache = new WeakMap<
  CraftingState,
  {
    config: OptimizerConfig;
    conditionEffects: ConditionEffect[];
    contextVariables: Readonly<Record<string, number>> | undefined;
    variables: Readonly<ScalingVariables>;
  }
>();

/** Every candidate at a node shares this frame; readers must overlay it. */
function getPreMasteryFrame(
  state: CraftingState,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  contextVariables: Readonly<Record<string, number>> | undefined,
): Readonly<ScalingVariables> {
  const cached = preMasteryFrameCache.get(state);
  if (
    cached?.config === config &&
    cached.conditionEffects === conditionEffects &&
    cached.contextVariables === contextVariables
  )
    return cached.variables;
  const variables = withContextVariables(
    buildPreMasteryActionVariables(
      state,
      config,
      conditionEffects,
      getHarmonyStatModifiers(state.harmonyData, config.craftingType),
    ),
    contextVariables,
  );
  preMasteryFrameCache.set(state, {
    config,
    conditionEffects,
    contextVariables,
    variables,
  });
  return variables;
}

function buildActionEvaluationFrame(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  includeRefinement = true,
  contextVariables?: Readonly<Record<string, number>>,
): ActionEvaluationFrame {
  let preMasteryVariables = getPreMasteryFrame(
    state,
    config,
    conditionEffects,
    contextVariables,
  );
  let mastery = resolveMasteryBonuses(state, skill, preMasteryVariables);
  if (hasMasteryUpgrades(mastery.upgrades)) {
    preMasteryVariables = withContextVariables(
      buildPreMasteryActionVariables(
        state,
        config,
        conditionEffects,
        getHarmonyStatModifiers(state.harmonyData, config.craftingType),
        mastery.upgrades,
      ),
      contextVariables,
    );
    mastery = resolveMasteryBonuses(state, skill, preMasteryVariables);
  }
  const variables = { ...preMasteryVariables };
  variables.control *= 1 + (mastery.bonuses.controlBonus || 0);
  variables.intensity *= 1 + (mastery.bonuses.intensityBonus || 0);
  variables.critchance += mastery.bonuses.critChanceBonus || 0;
  variables.critmultiplier += mastery.bonuses.critMultiplierBonus || 0;
  // Only the technique-effect frame receives this post-mastery refinement stat;
  // payment and trigger frames retain the ordinary folded crit chance.
  if (
    includeRefinement &&
    skill.actionKind !== 'item' &&
    skill.type === 'refine'
  )
    variables.critchance += variables.refinementCritChance;
  variables.successChanceBonus += mastery.bonuses.successChanceBonus || 0;
  // Private read-only inputs only: effect/progress outputs remain caller-owned.
  // A transition passes this exact frame down to its gain calculation rather
  // than repeating the condition/harmony overlay and two-pass mastery fold.
  return { preMasteryVariables, variables, mastery };
}

interface PostCostStabilityFrame {
  effectiveCosts: EffectiveActionCosts;
  stabilityAfterCosts: number;
  stabilityPenaltyAfterSetup: number;
  maxStabilityAfterSetup: number;
}

/**
 * Calculate actual action costs after all modifiers using game order/rounding.
 *
 * Runtime order (getPoolCost / getStabilityCost):
 * - Ordinary and Reaction reductions share the p7r cost-stat fold, followed by
 *   condition reductions/penalties, before the single cost floor.
 * - Pool: add poolCostFlat (clamped at 0), then floor the scaled cost.
 * - Stability: floor the scaled spending (ceil its negative delta).
 * - Only Enhancing Echo applies a *separate outer* floor:
 *     pool      = Math.floor(getPoolCost(...) * harmonyPoolMultiplier)
 *     stability = Math.floor(getStabilityCost(...) * harmonyStabilityMultiplier)
 *   Folding Echo into the reductions would drift by 1 on fractional cases.
 */
export function calculateEffectiveActionCosts(
  state: CraftingState,
  skill: SkillDefinition,
  minStability: number,
  conditionEffects: ConditionEffect[] = [],
  config?: OptimizerConfig,
): EffectiveActionCosts {
  const activeBuffs = getResolvedActiveBuffs(state, config);
  let poolCostFlat = Math.floor(state.poolCostFlat);
  let qiReduction = state.qiCostReduction;
  let qiPenalty = state.qiCostPenalty;
  let stabilityReduction = state.stabilityCostReduction;
  let stabilityPenalty = state.stabilityCostPenalty;
  let legacyQiMultiplier = 1;
  let legacyStabilityMultiplier = 1;
  let harmonyPoolMultiplier = 1;
  let harmonyStabilityMultiplier = 1;

  // Only run the heavier runtime-derivation path when active buffs
  // can actually modify costs. This avoids unnecessary overhead in search.
  if (config) {
    let hasCostAffectingBuff = false;
    let hasPoolCostPercentageBuff = false;
    let hasStabilityCostPercentageBuff = false;
    activeBuffs.forEach((tracked) => {
      const stats = tracked.definition?.stats;
      if (!stats) return;
      if (stats.poolCostPercentage !== undefined) {
        hasPoolCostPercentageBuff = true;
        hasCostAffectingBuff = true;
      }
      if (stats.stabilityCostPercentage !== undefined) {
        hasStabilityCostPercentageBuff = true;
        hasCostAffectingBuff = true;
      }
      if (
        !hasCostAffectingBuff &&
        (stats.poolCostFlat ||
          stats.qiCostReduction ||
          stats.qiCostPenalty ||
          stats.stabilityCostReduction ||
          stats.stabilityCostPenalty)
      ) {
        hasCostAffectingBuff = true;
      }
    });
    const baseHarmonyMods = getHarmonyStatModifiers(
      state.harmonyData,
      config.craftingType,
    );
    // Enhancing Echo scales this action's costs from the pre-action attunement:
    // echoing the attuned type halves them, breaking the echo doubles them.
    const harmonyCostMultipliers = getHarmonyCostMultipliers(
      state.harmonyData,
      config.craftingType,
      skill.type,
    );
    harmonyPoolMultiplier = harmonyCostMultipliers.poolCostPercentage / 100;
    harmonyStabilityMultiplier =
      harmonyCostMultipliers.stabilityCostPercentage / 100;

    if (hasCostAffectingBuff) {
      // Read only the buffed cost channels. The full action frame's condition
      // and harmony overlays would copy every variable just to neutralize both
      // cost multipliers again. Keep its legacy percentage rounding below.
      const runtimeVars = getBuffedTechniqueVariables(
        state,
        config,
        activeBuffs,
      );
      poolCostFlat = Math.floor(runtimeVars.poolCostFlat ?? 0);
      qiReduction = runtimeVars.qiCostReduction;
      qiPenalty = runtimeVars.qiCostPenalty;
      stabilityReduction = runtimeVars.stabilityCostReduction;
      stabilityPenalty = runtimeVars.stabilityCostPenalty;
      // Compatibility percentages are not runtime cost channels. Their old
      // floor/ratio applies only on the side that actually has a legacy buff;
      // otherwise it would truncate a fractional modern baseline (84.5 -> 84).
      if (hasPoolCostPercentageBuff) {
        legacyQiMultiplier =
          normalizeRuntimeCostPercentage(
            Math.floor(
              (normalizeRuntimeCostPercentage(runtimeVars.poolCostPercentage) /
                100) *
                100,
            ),
          ) / Math.max(1e-10, state.poolCostPercentage);
      }
      if (hasStabilityCostPercentageBuff) {
        legacyStabilityMultiplier =
          normalizeRuntimeCostPercentage(
            Math.floor(
              (normalizeRuntimeCostPercentage(
                runtimeVars.stabilityCostPercentage,
              ) /
                100) *
                100,
            ),
          ) / Math.max(1e-10, state.stabilityCostPercentage);
      }
    }
    if (baseHarmonyMods.qiCostReduction !== 0)
      qiReduction = combineCostStat(
        true,
        qiReduction,
        baseHarmonyMods.qiCostReduction,
      );
    if (baseHarmonyMods.stabilityCostReduction !== 0)
      stabilityReduction = combineCostStat(
        true,
        stabilityReduction,
        baseHarmonyMods.stabilityCostReduction,
      );
  }
  // Condition effects multiply the cost *percentages* rather than the raw
  // costs, and are folded in before any rounding:
  //   e === 'poolCostPercentage' && effects.forEach(e => e.kind === 'pool' && (o *= e.multiplier))
  for (const effect of conditionEffects) {
    if (effect.multiplier === undefined) continue;
    if (effect.kind === 'pool') {
      if (effect.multiplier < 1)
        qiReduction = combineCostStat(
          true,
          qiReduction,
          (1 - effect.multiplier) * 100,
        );
      else
        qiPenalty = combineCostStat(
          false,
          qiPenalty,
          (effect.multiplier - 1) * 100,
        );
    } else if (effect.kind === 'stability') {
      if (effect.multiplier < 1)
        stabilityReduction = combineCostStat(
          true,
          stabilityReduction,
          (1 - effect.multiplier) * 100,
        );
      else
        stabilityPenalty = combineCostStat(
          false,
          stabilityPenalty,
          (effect.multiplier - 1) * 100,
        );
    }
  }

  const qiCost = skill.noQiCost
    ? 0
    : Math.floor(
        floorCost(
          (getEffectiveQiCost(skill) + poolCostFlat) *
            costMultiplier(qiReduction, qiPenalty) *
            legacyQiMultiplier,
        ) * harmonyPoolMultiplier,
      );
  const stabilityCost = Math.floor(
    floorCost(
      getEffectiveStabilityCost(skill) *
        costMultiplier(stabilityReduction, stabilityPenalty) *
        legacyStabilityMultiplier,
    ) * harmonyStabilityMultiplier,
  );

  // getPoolCost: `r = e; if (flat) r = max(0, r + flat); if (pct) r = floor(r * pct / 100)`
  // The flat surcharge is added *before* the percentage, and only one floor runs.

  // getStabilityCost: `n = -e; if (pct) n = ceil(n * pct / 100); return -n`
  // i.e. a single ceil applied to the negative stability delta.

  return {
    qiCost: Math.max(0, qiCost),
    stabilityCost,
    requiredPostStability: Math.max(0, minStability),
  };
}

function buildPostCostStabilityFrame(
  state: CraftingState,
  skill: SkillDefinition,
  minStability: number,
  conditionEffects: ConditionEffect[] = [],
  config?: OptimizerConfig,
  contextVariables?: Readonly<Record<string, number>>,
): PostCostStabilityFrame {
  const isItemAction = skill.actionKind === 'item';
  const consumesTurn = skill.consumesTurn ?? !isItemAction;
  const effectiveCosts = calculateEffectiveActionCosts(
    state,
    skill,
    minStability,
    conditionEffects,
    config,
  );

  let stabilityPenaltyAfterSetup = state.stabilityPenalty;

  // 0.7.8 Illume Crucible seal, mirrored from `applySkill`.
  const maxStabilitySealed = hasSealedMaxStabilityBuff(state.buffs);

  // 0.7.20 resource interceptors can scale or prevent max-stability changes,
  // including the per-turn decay. Preview-only: side effects are not executed.
  const activeBuffs = config
    ? getResolvedActiveBuffs(state, config)
    : undefined;
  let interceptVars: ScalingVariables | undefined;
  const interceptMaxStability = (amount: number): number => {
    if (!config || !activeBuffs || !hasEffectInterceptors(activeBuffs)) {
      return amount;
    }
    interceptVars ??= {
      ...buildActionEvaluationFrame(
        state,
        skill,
        config,
        conditionEffects,
        true,
        contextVariables,
      ).variables,
      step: state.step,
    };
    return interceptCraftingAmount(
      activeBuffs,
      'maxStability',
      amount,
      'resource',
      state,
      interceptVars,
      true,
      isItemAction ? undefined : skill.type,
      () => undefined,
      new Set<string>(),
    );
  };

  if (
    consumesTurn &&
    (!skill.preventsMaxStabilityDecay || maxStabilitySealed)
  ) {
    stabilityPenaltyAfterSetup -= interceptMaxStability(-1);
  }
  stabilityPenaltyAfterSetup = Math.min(
    stabilityPenaltyAfterSetup,
    state.initialMaxStability,
  );

  let maxStabilityAfterSetup =
    state.initialMaxStability - stabilityPenaltyAfterSetup;
  if (skill.maxStabilityChange) {
    const interceptedChange = interceptMaxStability(skill.maxStabilityChange);
    const effectiveMaxStabilityChange =
      maxStabilitySealed && interceptedChange > 0 ? 0 : interceptedChange;
    stabilityPenaltyAfterSetup = Math.min(
      state.initialMaxStability,
      Math.max(0, stabilityPenaltyAfterSetup - effectiveMaxStabilityChange),
    );
    maxStabilityAfterSetup =
      state.initialMaxStability - stabilityPenaltyAfterSetup;
  }
  if (skill.restoresMaxStabilityToFull && !maxStabilitySealed) {
    stabilityPenaltyAfterSetup = 0;
    maxStabilityAfterSetup = state.initialMaxStability;
  }

  return {
    effectiveCosts,
    stabilityAfterCosts: state.stability - effectiveCosts.stabilityCost,
    stabilityPenaltyAfterSetup,
    maxStabilityAfterSetup,
  };
}

function clampDisplayedStabilityGain(
  gain: number,
  frame: PostCostStabilityFrame,
): number {
  if (!Number.isFinite(gain) || gain <= 0) {
    return gain;
  }

  const availableHeadroom =
    frame.maxStabilityAfterSetup - Math.max(0, frame.stabilityAfterCosts);
  if (availableHeadroom <= 0) {
    return 0;
  }

  return Math.min(gain, availableHeadroom);
}

/**
 * Calculate gains for Disciplined Touch skill.
 * Converts existing buffs into completion and perfection gains.
 *
 * The runtime defines both halves against Qi Intensity:
 *   effects: [
 *     { kind: 'perfection', amount: { value: 0.5, stat: 'intensity', upgradeKey: 'perfection' } },
 *     { kind: 'completion',  amount: { value: 0.5, stat: 'intensity', upgradeKey: 'perfection' } },
 *   ]
 * so perfection scales with intensity too, not control.
 *
 * @param state - Current crafting state with buff information
 * @param skill - The Disciplined Touch skill definition with multipliers
 * @param config - Optimizer config with base stats
 * @param conditionEffects - Current condition effects
 */
export function calculateDisciplinedTouchGains(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[] = [],
  options: SkillGainOptions = {},
): SkillGains {
  return calculateDisciplinedTouchGainsWithFrame(
    state,
    skill,
    config,
    conditionEffects,
    options,
  );
}

function calculateDisciplinedTouchGainsWithFrame(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  options: SkillGainOptions,
  frame = buildActionEvaluationFrame(
    state,
    skill,
    config,
    conditionEffects,
    true,
    gainContextVariables(options, config),
  ),
  critActionId?: number,
): SkillGains {
  const effectiveVars = frame.variables;

  // Use skill's multipliers (baseCompletionGain and basePerfectionGain)
  // These are typically 0.5 each for Disciplined Touch
  const completionGain = safeFloor(
    safeMultiply(skill.baseCompletionGain, effectiveVars.intensity),
  );
  const perfectionGain = safeFloor(
    safeMultiply(skill.basePerfectionGain, effectiveVars.intensity),
  );

  // Apply crit (only to positive gains)
  const includeExpectedValue = options.includeExpectedValue ?? true;
  const critMultiplier = includeExpectedValue
    ? previewBarCrit(
        effectiveVars,
        state.buffs,
        skill.actionKind === 'item' ||
          (completionGain <= 0 && perfectionGain <= 0)
          ? undefined
          : (critActionId ?? nextCritActionId(state.buffs)),
      )
    : 1;

  return {
    completion: safeFloor(
      applyGainBoost(
        safeMultiply(completionGain, critMultiplier),
        effectiveVars.completionBoost,
      ),
    ),
    perfection: safeFloor(
      applyGainBoost(
        safeMultiply(perfectionGain, critMultiplier),
        effectiveVars.perfectionBoost,
      ),
    ),
    stability: 0,
  };
}

/**
 * Calculate the gains from applying a skill to the current state.
 *
 * Game-accurate implementation based on CraftingStuff source:
 * 1. Apply mastery bonuses to base stats
 * 2. Apply condition effects to stats
 * 3. Calculate gains using scaling formulas
 * 4. Apply expected crit multiplier (excess crit converts per `CritConversion`)
 * 5. Apply success chance for expected value
 *
 * @param state - Current crafting state
 * @param skill - Skill being applied
 * @param config - Optimizer config with base stats
 * @param conditionEffects - Current condition effects
 */
export function calculateSkillGains(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[] = [],
  options: SkillGainOptions = {},
): SkillGains {
  return calculateSkillGainsWithFrame(
    state,
    skill,
    config,
    conditionEffects,
    options,
  );
}

function calculateSkillGainsWithFrame(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  options: SkillGainOptions,
  frame?: ActionEvaluationFrame,
): SkillGains {
  const includeExpectedValue = options.includeExpectedValue ?? true;
  if (
    skill.effects?.length &&
    (hasEffectInterceptors(state.buffs) ||
      needsOrderedCritBars(state.buffs) ||
      skillCreatesOrderedBuff(skill))
  ) {
    const prepared = prepareActionPhases(
      state,
      skill,
      config,
      conditionEffects,
      config.targetCompletion ?? 0,
      config.targetPerfection ?? 0,
      {
        ...options,
        successChance: includeExpectedValue ? options.successChance : 1,
      },
    );
    const paymentCosts =
      prepared.context.paymentCosts ??
      calculateEffectiveActionCosts(
        prepared.state,
        skill,
        config.minStability,
        conditionEffects,
        config,
      );
    const phase: ActionPhaseContext = {
      ...prepared.context,
      preview: true,
      includeExpectedValue,
      paymentCosts:
        options.stabilityCost === undefined
          ? paymentCosts
          : {
              ...paymentCosts,
              stabilityCost: options.stabilityCost,
              stabilityOutcomes: undefined,
            },
    };
    applySkillTransition(
      prepared.state,
      { ...skill, consumesTurn: false },
      config,
      conditionEffects,
      config.targetCompletion ?? 0,
      config.targetPerfection ?? 0,
      phase,
    );
    const gains = phase.previewGains!;
    // Listener progress joins the gains after the technique's own cap; apply
    // the transition's hard bar caps to the combined total.
    const capped = (value: number, cap: number | undefined): number =>
      cap !== undefined && Number.isFinite(cap) ? Math.min(value, cap) : value;
    return {
      ...gains,
      completion:
        capped(
          prepared.state.completion + gains.completion,
          config.maxCompletion,
        ) - state.completion,
      perfection:
        capped(
          prepared.state.perfection + gains.perfection,
          config.maxPerfection,
        ) - state.perfection,
      stability: gains.stability + prepared.state.stability - state.stability,
      // The setup source includes toxicity payment, before listeners/masteries.
      // Count their cleanse without subtracting the toxicity cost from it.
      toxicityCleanse:
        (gains.toxicityCleanse ?? 0) +
        (prepared.context.nativeSource ?? state).toxicity -
        prepared.state.toxicity,
    };
  }
  return calculateUninterceptedSkillGains(
    state,
    skill,
    config,
    conditionEffects,
    options,
    frame,
  );
}

/** Established aggregate EV model, also used to normalize inert bar listeners. */
function calculateUninterceptedSkillGains(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  options: SkillGainOptions,
  frame?: ActionEvaluationFrame,
  critActionId?: number,
): SkillGains {
  const includeExpectedValue = options.includeExpectedValue ?? true;
  const clampPredictedProgressGain = (
    gain: number,
    current: number,
    cap: number | undefined,
  ): number => {
    if (cap === undefined || !Number.isFinite(cap) || gain <= 0) {
      return gain;
    }
    const remaining = cap - current;
    if (remaining <= 0) {
      return 0;
    }
    return Math.min(gain, remaining);
  };

  /**
   * Expected progress for one action, clamping *before* the success-chance
   * weighting.
   *
   * The order matters. On success the game grants `min(gain, headroom)`, because
   * value past the top band is worthless; on failure it grants nothing. So the
   * expectation is `p * min(gain, headroom)`.
   *
   * Weighting first and clamping second - `min(p * gain, headroom)` - silently
   * erases the failure risk of any technique whose raw gain overshoots the
   * headroom, making an unreliable burst look like a guaranteed bar-filler.
   */
  const expectedProgressGain = (
    gainWithCrit: number,
    current: number,
    cap: number | undefined,
    expectedFactor: number,
  ): number =>
    safeFloor(
      safeMultiply(
        clampPredictedProgressGain(safeFloor(gainWithCrit), current, cap),
        expectedFactor,
      ),
    );

  // Handle Disciplined Touch specially - it uses both intensity and control with buffs
  if (skill.isDisciplinedTouch) {
    const disciplined = calculateDisciplinedTouchGainsWithFrame(
      state,
      skill,
      config,
      conditionEffects,
      options,
      frame,
      critActionId,
    );
    return {
      ...disciplined,
      completion: safeFloor(
        clampPredictedProgressGain(
          disciplined.completion,
          state.completion,
          config.maxCompletion,
        ),
      ),
      perfection: safeFloor(
        clampPredictedProgressGain(
          disciplined.perfection,
          state.perfection,
          config.maxPerfection,
        ),
      ),
    };
  }

  const evaluation =
    frame ??
    buildActionEvaluationFrame(
      state,
      skill,
      config,
      conditionEffects,
      true,
      gainContextVariables(options, config),
    );
  const masteryUpgrades = evaluation.mastery.upgrades;
  const scalingVars = evaluation.variables;

  const critFactor = includeExpectedValue
    ? previewBarCrit(
        scalingVars,
        state.buffs,
        skill.actionKind === 'item'
          ? undefined
          : (critActionId ?? nextCritActionId(state.buffs)),
      )
    : 1;

  const baseSuccessChance = skill.successChance ?? 1;
  const totalSuccessChance =
    options.successChance ??
    Math.min(
      1,
      Math.max(0, baseSuccessChance + scalingVars.successChanceBonus),
    );

  // Expected value = successChance * (gains with crit).
  // Note: Only positive gains can crit (matching game behavior).
  const expectedFactor = includeExpectedValue ? totalSuccessChance : 1;

  // Preferred path: evaluate authoritative technique effects.
  if (skill.effects && skill.effects.length > 0) {
    let completionGain = 0;
    let uncrittableCompletion = 0;
    let perfectionGain = 0;
    let stabilityGain = 0;
    let toxicityCleanse = 0;
    // 0.7.7+ triggered buff effects also consume per-application bar ordering
    // (True Bifang Flame takes the max single-application percentGained).
    const recordBars =
      needsBarContributions(config) || hasTriggeredEffectBuffs(state.buffs);
    const barContributions: BarContribution[] = [];
    const stabilityCost =
      options.stabilityCost ??
      (skill.effects.some((effect) => effect.condition?.kind === 'stability')
        ? calculateEffectiveActionCosts(
            state,
            skill,
            config.minStability,
            conditionEffects,
            config,
          ).stabilityCost
        : 0);
    const progress: LiveProgress = {
      completion: state.completion,
      perfection: state.perfection,
      stability: state.stability - stabilityCost,
    };

    for (const effect of skill.effects) {
      if (!effect) continue;
      const conditionResult = evaluateLiveProgressCondition(
        effect.condition,
        state,
        scalingVars,
        0,
        progress,
      );
      if (!conditionResult.met || conditionResult.probability <= 0) {
        continue;
      }
      const conditionFactor = conditionResult.probability;
      advanceTechniqueProgress(
        progress,
        effect,
        scalingVars,
        masteryUpgrades,
        conditionFactor,
        takesCrit(effect) ? critFactor : 1,
      );

      switch (effect.kind) {
        case 'completion': {
          let amount =
            evaluateScalingWithMasteryUpgrades(
              effect.amount,
              masteryUpgrades,
              scalingVars,
              0,
            ) * conditionFactor;
          if (amount < 0 && (effect.amount?.value ?? 0) > 0) {
            amount = 0;
          }
          if (effect.canCrit === false && amount > 0)
            uncrittableCompletion += amount;
          else completionGain += amount;
          if (recordBars && amount !== 0) {
            barContributions.push({ bar: 'completion', amount });
          }
          break;
        }
        case 'perfection': {
          let amount =
            evaluateScalingWithMasteryUpgrades(
              effect.amount,
              masteryUpgrades,
              scalingVars,
              0,
            ) * conditionFactor;
          if (amount < 0 && (effect.amount?.value ?? 0) > 0) {
            amount = 0;
          }
          perfectionGain += amount;
          if (recordBars && amount !== 0) {
            barContributions.push({ bar: 'perfection', amount });
          }
          break;
        }
        case 'stability':
          stabilityGain +=
            appliedStabilityAmount(
              applyGainBoost(
                evaluateScalingWithMasteryUpgrades(
                  effect.amount,
                  masteryUpgrades,
                  scalingVars,
                  0,
                ),
                scalingVars.stabilityBoost,
              ),
              scalingVars,
            ) * conditionFactor;
          break;
        case 'cleanseToxicity':
          toxicityCleanse +=
            evaluateScalingWithMasteryUpgrades(
              effect.amount,
              masteryUpgrades,
              scalingVars,
              0,
            ) * conditionFactor;
          break;
      }
    }

    // 0.7.10: boost stats multiply positive gains after the crit multiplier,
    // matching the runtime apply* helpers.
    const completionWithCrit =
      (completionGain > 0
        ? applyGainBoost(
            completionGain * critFactor,
            scalingVars.completionBoost,
          )
        : completionGain) +
      applyGainBoost(uncrittableCompletion, scalingVars.completionBoost);
    const perfectionWithCrit =
      perfectionGain > 0
        ? applyGainBoost(
            perfectionGain * critFactor,
            scalingVars.perfectionBoost,
          )
        : perfectionGain;
    return {
      completion: expectedProgressGain(
        completionWithCrit,
        state.completion,
        config.maxCompletion,
        expectedFactor,
      ),
      perfection: expectedProgressGain(
        perfectionWithCrit,
        state.perfection,
        config.maxPerfection,
        expectedFactor,
      ),
      stability: safeFloor(safeMultiply(stabilityGain, expectedFactor)),
      toxicityCleanse: safeFloor(safeMultiply(toxicityCleanse, expectedFactor)),
      barContributions,
    };
  }

  // Legacy fallback path for tests/offline fixtures that only provide scalar fields.
  let completionGain = skill.baseCompletionGain;
  let perfectionGain = skill.basePerfectionGain;
  let stabilityGain = skill.stabilityGain;
  let toxicityCleanse = skill.toxicityCleanse || 0;

  // Stack-based buff scaling for techniques that consume buffs
  if (
    skill.buffCost &&
    !skill.scalesWithControl &&
    !skill.scalesWithIntensity
  ) {
    const have = state.getBuffStacks(skill.buffCost.buffName);
    const stacksUsed = skill.buffCost.consumeAll
      ? have
      : Math.min(have, skill.buffCost.amount ?? 0);
    if (stacksUsed > 1) {
      completionGain = safeMultiply(completionGain, stacksUsed);
      perfectionGain = safeMultiply(perfectionGain, stacksUsed);
      stabilityGain = safeMultiply(stabilityGain, stacksUsed);
      toxicityCleanse = safeMultiply(toxicityCleanse, stacksUsed);
    }
  }

  if (skill.scalesWithControl) {
    perfectionGain = safeFloor(
      safeMultiply(skill.basePerfectionGain, scalingVars.control),
    );
    completionGain =
      skill.baseCompletionGain > 0
        ? safeFloor(safeMultiply(skill.baseCompletionGain, scalingVars.control))
        : 0;
  }
  if (skill.scalesWithIntensity && skill.type === 'fusion') {
    completionGain = safeFloor(
      safeMultiply(skill.baseCompletionGain, scalingVars.intensity),
    );
  }

  return {
    completion: expectedProgressGain(
      completionGain > 0
        ? applyGainBoost(
            safeMultiply(completionGain, critFactor),
            scalingVars.completionBoost,
          )
        : safeMultiply(completionGain, critFactor),
      state.completion,
      config.maxCompletion,
      expectedFactor,
    ),
    perfection: expectedProgressGain(
      perfectionGain > 0
        ? applyGainBoost(
            safeMultiply(perfectionGain, critFactor),
            scalingVars.perfectionBoost,
          )
        : safeMultiply(perfectionGain, critFactor),
      state.perfection,
      config.maxPerfection,
      expectedFactor,
    ),
    stability: safeFloor(
      safeMultiply(
        stabilityGain > 0
          ? applyGainBoost(stabilityGain, scalingVars.stabilityBoost)
          : stabilityGain,
        expectedFactor,
      ),
    ),
    toxicityCleanse: safeFloor(safeMultiply(toxicityCleanse, expectedFactor)),
  };
}

/**
 * Calculate display-facing gains using the same post-cost stability cap that
 * applySkill() enforces, so recommendation previews do not advertise restore
 * amounts that cannot actually fit under the current max stability.
 */
export function calculateDisplayedSkillGains(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[] = [],
  options: SkillGainOptions = {},
): SkillGains {
  const gains = calculateSkillGains(
    state,
    skill,
    config,
    conditionEffects,
    options,
  );
  if (gains.stability <= 0) {
    return gains;
  }

  const frame = buildPostCostStabilityFrame(
    state,
    skill,
    config.minStability,
    conditionEffects,
    config,
    gainContextVariables(options, config),
  );

  return {
    ...gains,
    stability: safeFloor(clampDisplayedStabilityGain(gains.stability, frame)),
  };
}

/**
 * Read the minimum cleaned stability/maximum and live probability mass from
 * the real transition's stability projection, not a second effect interpreter.
 */
export function calculateActionSurvivabilityFloor(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[] = [],
  currentCondition?: string,
  appliedState?: CraftingState,
): ActionSurvivabilityFloor | null {
  // Search already executed this candidate. Reuse that exact projection,
  // including its target-dependent listener context, without caching by value
  // or accepting a state from another action/forced-success transition.
  const inputs = appliedState && appliedActionInputs.get(appliedState);
  if (
    inputs &&
    inputs.state === state &&
    inputs.skill === skill &&
    inputs.config === config &&
    inputs.conditionEffects === conditionEffects &&
    inputs.currentCondition === currentCondition &&
    inputs.successChance === undefined
  ) {
    return { ...appliedSurvivabilityFloors.get(appliedState!)! };
  }
  const next = applySkill(
    state,
    skill,
    config,
    conditionEffects,
    0,
    currentCondition,
  );
  return next ? { ...appliedSurvivabilityFloors.get(next)! } : null;
}

/** Survival-only resource means from this exact transition; bars remain EV. */
export function getSurvivalConditionedState(
  appliedState: CraftingState,
): CraftingState {
  const conditioned = appliedSurvivalConditionedStability.get(appliedState);
  if (
    !conditioned ||
    (conditioned.stability === appliedState.stability &&
      conditioned.stabilityPenalty === appliedState.stabilityPenalty)
  ) {
    return appliedState;
  }
  const nativeVariables = appliedState.nativeVariables
    ? {
        ...appliedState.nativeVariables,
        stability: conditioned.stability,
        stabilitypenalty: conditioned.stabilityPenalty,
        maxstability:
          appliedState.initialMaxStability - conditioned.stabilityPenalty,
      }
    : appliedState.nativeVariables;
  return appliedState.copy({ ...conditioned, nativeVariables });
}

/**
 * Check if a condition requirement is met by the current condition.
 * Skills require EXACT condition match - e.g., Harmonious skills only work during Harmonious (positive),
 * NOT during Brilliant (veryPositive). This matches the game's behavior.
 */
export function checkConditionRequirement(
  requirement: string,
  current: string,
): boolean {
  const req = normalizeCondition(requirement);
  const cur = normalizeCondition(current);
  if (!req || !cur) return false;

  // Exact match required - skills with condition requirements only work during that exact condition
  // e.g., Harmonious (positive) skills do NOT work during Brilliant/Excellent (veryPositive)
  return req === cur;
}

/**
 * Get effective qi cost after mastery reductions.
 */
export function getEffectiveQiCost(skill: SkillDefinition): number {
  const mastery = skill.mastery || {};
  const reduction = mastery.poolCostReduction || 0;
  if (Math.abs(reduction) <= 1) {
    return Math.max(0, Math.ceil(skill.qiCost * (1 - reduction)));
  }
  return Math.max(0, skill.qiCost - reduction);
}

/**
 * Get effective stability cost after mastery reductions.
 */
export function getEffectiveStabilityCost(skill: SkillDefinition): number {
  const mastery = skill.mastery || {};
  const reduction = mastery.stabilityCostReduction || 0;
  if (Math.abs(reduction) <= 1) {
    return Math.max(0, Math.ceil(skill.stabilityCost * (1 - reduction)));
  }
  return Math.max(0, skill.stabilityCost - reduction);
}

/**
 * Check if a skill can be applied given the current state.
 * Now handles cooldowns, toxicity, mastery cost reductions, and condition requirements.
 */
function isSkillBlockedAtMaxStacks(
  state: CraftingState,
  skill: SkillDefinition,
): boolean {
  if (!skill.disableAtMaxStacks || !skill.effects?.length) {
    return false;
  }
  return skill.effects.some((effect) => {
    if (effect?.kind !== 'createBuff' || !effect.buff?.name) return false;
    const maxStacks = effect.buff.maxStacks;
    if (maxStacks === undefined) return false;
    const currentStacks = state.getBuffStacks(
      normalizeBuffName(effect.buff.name),
    );
    return currentStacks > 0 && currentStacks >= maxStacks;
  });
}

export function canApplySkill(
  state: CraftingState,
  skill: SkillDefinition,
  minStability: number,
  maxToxicity: number = 0,
  currentCondition?: string,
  conditionEffects: ConditionEffect[] = [],
  pillsPerRound: number = 1,
  config?: OptimizerConfig,
): boolean {
  if (state.qiDroplets < (skill.dropletCost ?? 0)) return false;
  const isItemAction = skill.actionKind === 'item';

  // Game requires current stability to be above 0 to perform actions.
  if (state.stability <= 0) {
    return false;
  }

  // Techniques with firstActionOnly / minStability / disableAtMaxStacks gates
  // must be enforced directly so Web Worker searches match native canUseAction.
  if (!isItemAction) {
    if (skill.firstActionOnly && state.step !== 0) {
      return false;
    }
    if (
      skill.minStability !== undefined &&
      state.stability <= skill.minStability
    ) {
      return false;
    }
    if (isSkillBlockedAtMaxStacks(state, skill)) {
      return false;
    }
  }

  // Check cooldown (techniques only)
  if (!isItemAction && state.isOnCooldown(skill.key)) {
    return false;
  }

  // Check condition requirement (exact match in AFNM canUseAction)
  if (!isItemAction && skill.conditionRequirement && currentCondition) {
    const conditionMet = checkConditionRequirement(
      skill.conditionRequirement,
      currentCondition,
    );
    if (!conditionMet) {
      return false;
    }
  }

  // Check buff requirements (stack-based buffs)
  if (!isItemAction && skill.buffRequirement) {
    const have = state.getBuffStacks(skill.buffRequirement.buffName);
    if (have < skill.buffRequirement.amount) {
      return false;
    }
  }

  // Check buff costs (consumed on use)
  if (!isItemAction && skill.buffCost) {
    const have = state.getBuffStacks(skill.buffCost.buffName);
    const required = skill.buffCost.consumeAll
      ? 1
      : (skill.buffCost.amount ?? 0);
    if (required > 0 && have < required) {
      return false;
    }
  }

  if (isItemAction) {
    const itemKey = normalizeBuffName(skill.itemName || skill.key);
    const remaining = state.items.get(itemKey) ?? 0;
    if (remaining <= 0) {
      return false;
    }

    if (skill.reagentOnlyAtStepZero && state.step !== 0) {
      return false;
    }

    const perTurnLimit = Math.max(1, Math.floor(pillsPerRound || 1));
    if (state.consumedPillsThisTurn >= perTurnLimit) {
      return false;
    }
  }

  const effectiveCosts = calculateEffectiveActionCosts(
    state,
    skill,
    minStability,
    conditionEffects,
    config,
  );

  // Check qi requirement
  if (state.qi < effectiveCosts.qiCost) {
    return false;
  }

  // Check toxicity requirement for alchemy crafting
  // Skill cannot be used if it would push toxicity over max
  if (maxToxicity > 0 && skill.toxicityCost) {
    if (state.toxicity + skill.toxicityCost > maxToxicity) {
      return false;
    }
  }

  if (!isItemAction) {
    const nativeCanUse = runNativeCanUseActionPrecheck({
      state,
      skill,
      currentCondition,
      conditionEffects,
      maxToxicity,
      minStability,
      pillsPerRound,
      effectiveQiCost: effectiveCosts.qiCost,
    });
    if (nativeCanUse === false) {
      return false;
    }
  }

  return true;
}

/**
 * Apply a skill to the state and return the new state.
 * Returns null if the skill cannot be applied.
 *
 * Game-accurate implementation based on CraftingStuff source:
 * 1. Apply toxicity cost
 * 2. Consume buff costs
 * 3. Apply pool/stability costs
 * 4. Execute technique effects
 * 5. Process turn (cooldowns, buff effects, condition advance, max stability decay)
 * 6. Update completion bonus
 *
 * @param state - Current crafting state
 * @param skill - Skill to apply
 * @param config - Optimizer config
 * @param conditionEffects - Current condition effects
 * @param targetCompletion - Target completion for completion bonus calculation
 */
interface ActionPhaseContext {
  critActionId?: number;
  preview?: boolean;
  includeExpectedValue?: boolean;
  previewGains?: SkillGains;
  existingBuffNames: Pick<ReadonlySet<string>, 'has'>;
  successChance?: number;
  masteryPhase?: boolean;
  barStart: CraftingState;
  barContributions: BarContribution[];
  paymentCosts?: EffectiveActionCosts;
  nativeSource?: CraftingState;
  stabilityProjection?: StabilityProjection;
  /** Condition in force while the action resolves (`SkillGainOptions`). */
  currentCondition?: string;
  /** Runtime condition/harmony flag variables for this action. */
  contextVariables?: Readonly<Record<string, number>>;
}

const masteryPhaseSkills = new WeakMap<
  SkillDefinition,
  WeakMap<TechniqueEffect[], SkillDefinition>
>();

function masteryPhaseSkill(
  skill: SkillDefinition,
  effects: TechniqueEffect[],
): SkillDefinition {
  let phases = masteryPhaseSkills.get(skill);
  if (!phases) {
    phases = new WeakMap();
    masteryPhaseSkills.set(skill, phases);
  }
  const cached = phases.get(effects);
  if (cached) return cached;
  const phase: SkillDefinition = {
    name: skill.name,
    key: skill.key,
    type: skill.type,
    qiCost: 0,
    noQiCost: true,
    stabilityCost: 0,
    baseCompletionGain: 0,
    basePerfectionGain: 0,
    stabilityGain: 0,
    maxStabilityChange: 0,
    buffMultiplier: 1,
    buffType: BuffType.NONE,
    buffDuration: 0,
    consumesTurn: false,
    effects,
    masteryEntries: skill.masteryEntries?.filter(
      (entry) => entry.kind !== 'effect',
    ),
  };
  phases.set(effects, phase);
  return phase;
}

const PAYMENT_STAT_KEYS = [
  'poolCostFlat',
  'poolCostPercentage',
  'stabilityCostPercentage',
  'qiCostReduction',
  'qiCostPenalty',
  'stabilityCostReduction',
  'stabilityCostPenalty',
] as const;
type EffectMastery = {
  condition?: CraftingTechniqueCondition;
  effects: TechniqueEffect[];
};

function upsertBuffIntoMap(
  buffs: ActiveBuffMap,
  definition: BuffDefinition | undefined,
  stacksDelta: number,
  seedVariables?: ScalingVariables,
): number | undefined {
  if (!definition || !Number.isFinite(stacksDelta)) return;
  const delta = Math.floor(stacksDelta);
  if (delta === 0) return;
  const key = normalizeBuffName(definition.name);
  if (!key) return;
  const existing = buffs.get(key);
  const canStack =
    existing?.definition?.canStack ?? definition.canStack ?? true;
  const maxStacks = existing?.definition?.maxStacks ?? definition.maxStacks;
  if (existing && !canStack) return;
  let stacks = (existing?.stacks ?? 0) + delta;
  if (maxStacks) stacks = Math.min(stacks, maxStacks);
  if (existing) {
    buffs.set(key, {
      ...existing,
      definition: existing.definition ?? definition,
      stacks: Math.floor(stacks),
    });
  } else {
    buffs.set(key, {
      name: key,
      stacks: Math.floor(stacks),
      ...(definition.buffType !== undefined
        ? { buffType: definition.buffType }
        : {}),
      definition,
      internalState: seedBuffInternalState(definition, seedVariables),
    } as ActiveBuffMap extends Map<string, infer V> ? V : never);
  }
  return delta > 0 ? delta : undefined;
}

function hasPaymentStats(definition: BuffDefinition | undefined): boolean {
  return PAYMENT_STAT_KEYS.some(
    (key) => definition?.stats?.[key] !== undefined,
  );
}

function isLiteralScaling(scaling: Scaling | undefined): boolean {
  return !scaling || Object.keys(scaling).every((key) => key === 'value');
}

const literalPaymentBuffs = new WeakMap<BuffDefinition, boolean>();
function hasLiteralPaymentStats(
  definition: BuffDefinition | undefined,
): boolean {
  if (!definition) return true;
  const cached = literalPaymentBuffs.get(definition);
  if (cached !== undefined) return cached;
  const literal =
    !definition.triggeredEffects?.length &&
    PAYMENT_STAT_KEYS.every((key) => isLiteralScaling(definition.stats?.[key]));
  literalPaymentBuffs.set(definition, literal);
  return literal;
}

const constantActivePaymentBuffs = new WeakMap<BuffDefinition, boolean>();
function hasConstantActivePaymentStats(
  definition: BuffDefinition | undefined,
): boolean {
  if (!definition) return true;
  const cached = constantActivePaymentBuffs.get(definition);
  if (cached !== undefined) return cached;
  // Payment reads active buffs without mastery upgrades. upgradeKey is inert
  // metadata here, but NOT on buffs/stacks created by this action's masteries.
  const constant =
    !definition.triggeredEffects?.length &&
    PAYMENT_STAT_KEYS.every((key) =>
      Object.keys(definition.stats?.[key] ?? {}).every(
        (field) => field === 'value' || field === 'upgradeKey',
      ),
    );
  constantActivePaymentBuffs.set(definition, constant);
  return constant;
}

/** Constant cost stats cannot depend on the mastery bar/resource effects.
 * Project just buff creation for those common payloads; expressions, trigger
 * hooks and other mutations retain the full phase interpreter below. */
function literalMasteryPayment(
  start: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  entries: EffectMastery[],
): { costs?: EffectiveActionCosts; projectBuffs?: boolean } | undefined {
  const active = getResolvedActiveBuffs(start, config);
  let projectBuffs = false;
  if (
    Array.from(active.values()).some((buff) => {
      if (hasLiteralPaymentStats(buff.definition)) return false;
      projectBuffs = true;
      return !hasConstantActivePaymentStats(buff.definition);
    })
  )
    return undefined;
  // Interceptors can create payment buffs as numeric mastery side effects,
  // whether held or created earlier in this action; the full interpreter
  // replays those.
  if (
    Array.from(active.values()).some(
      (buff) => getCraftingEffectInterceptors(buff.definition).length > 0,
    )
  )
    return undefined;
  const costNames = new Set<string>();
  active.forEach((buff, key) => {
    if (hasPaymentStats(buff.definition)) costNames.add(key);
  });
  for (const entry of entries) {
    if (entry.condition && entry.condition.kind !== 'chance') return undefined;
    for (const effect of entry.effects) {
      if (effect.kind === 'createBuff') {
        if (
          getCraftingEffectInterceptors(effect.buff).length > 0 ||
          !hasLiteralPaymentStats(effect.buff) ||
          !isLiteralScaling(effect.stacks) ||
          (effect.condition && effect.condition.kind !== 'chance')
        )
          return undefined;
        if (hasPaymentStats(effect.buff))
          costNames.add(normalizeBuffName(effect.buff?.name));
      } else if (
        ![
          'completion',
          'perfection',
          'stability',
          'pool',
          'maxStability',
          'cleanseToxicity',
        ].includes(effect.kind)
      ) {
        return undefined;
      }
    }
  }
  // Newly admitted metadata cases must retain the general path's ENTIRE
  // probability tree, including non-payment effects. Dropping those branches
  // changes floating-point sums (e.g. 2.6 versus 2.6000000000000005). Project
  // only their states below; leave branch order, multiplications and reductions
  // untouched. Existing literal cases keep their original shortcut semantics.
  if (projectBuffs) return { projectBuffs: true };
  let outcomes = [{ probability: 1, buffs: active }];
  let varies = false;
  const creations = entries.map((entry) => ({
    ...entry,
    effects: entry.effects.filter(
      (effect) =>
        effect.kind === 'createBuff' &&
        costNames.has(normalizeBuffName(effect.buff?.name)),
    ),
  }));
  for (const entry of creations) {
    if (!entry.effects.length) continue;
    const probability =
      entry.condition?.kind === 'chance'
        ? Math.max(0, Math.min(1, entry.condition.percentage / 100))
        : 1;
    let next: typeof outcomes = [];
    for (const outcome of outcomes) {
      if (probability < 1)
        next.push({
          ...outcome,
          probability: outcome.probability * (1 - probability),
        });
      if (probability <= 0) continue;
      let block = [
        {
          buffs: outcome.buffs,
          probability: outcome.probability * probability,
        },
      ];
      for (const effect of entry.effects) {
        const chance =
          effect.condition?.kind === 'chance'
            ? Math.max(0, Math.min(1, effect.condition.percentage / 100))
            : 1;
        varies ||=
          (probability > 0 && probability < 1) || (chance > 0 && chance < 1);
        block = block.flatMap((branch) => {
          const result: typeof block = [];
          if (chance < 1)
            result.push({
              ...branch,
              probability: branch.probability * (1 - chance),
            });
          if (chance > 0) {
            const buffs = new Map(branch.buffs);
            upsertBuffIntoMap(
              buffs,
              effect.buff,
              evaluateScaling(effect.stacks, {} as ScalingVariables, 1),
            );
            result.push({ buffs, probability: branch.probability * chance });
          }
          return result;
        });
      }
      next = next.concat(block);
    }
    outcomes = next;
  }
  if (!varies) return {};
  const costs: EffectiveActionCosts = {
    qiCost: 0,
    stabilityCost: 0,
    requiredPostStability: Math.max(0, config.minStability),
    stabilityOutcomes: [],
  };
  let first: EffectiveActionCosts | undefined;
  let different = false;
  for (const outcome of outcomes) {
    const payment = calculateEffectiveActionCosts(
      start.copy({ buffs: outcome.buffs }),
      skill,
      config.minStability,
      conditionEffects,
      config,
    );
    if (first)
      different ||=
        payment.qiCost !== first.qiCost ||
        payment.stabilityCost !== first.stabilityCost;
    else first = payment;
    costs.qiCost += outcome.probability * payment.qiCost;
    costs.stabilityCost += outcome.probability * payment.stabilityCost;
    costs.stabilityOutcomes!.push({
      cost: payment.stabilityCost,
      probability: outcome.probability,
    });
  }
  return different ? { costs } : {};
}

function projectMasteryPaymentState(
  state: CraftingState,
  effects: TechniqueEffect[],
  config: OptimizerConfig,
): CraftingState {
  const buffs = new Map(getResolvedActiveBuffs(state, config));
  for (const effect of effects) {
    if (effect.kind !== 'createBuff') continue;
    upsertBuffIntoMap(
      buffs,
      effect.buff,
      evaluateScaling(effect.stacks, {} as ScalingVariables, 1),
    );
  }
  // All payment stats are constant, all created stacks are literal, and no
  // triggers/other buff mutations passed the gate. Bar/resource effects cannot
  // affect costs, so only the ordered buff insertions need interpretation.
  return state.copy({ buffs });
}

/** Resolve a phase gate without building an unused variable scope. */
function evaluateMasteryPhaseCondition(
  condition: CraftingTechniqueCondition | undefined,
  state: CraftingState,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  contextVariables?: Readonly<Record<string, number>>,
): ConditionEvaluation {
  // These gates do not read any variables. In particular, unconditional and
  // chance-gated mastery blocks need no extra full action-scope construction.
  if (!condition) return { met: true, probability: 1 };
  if (condition.kind === 'chance') {
    const probability = Math.max(0, Math.min(1, condition.percentage / 100));
    return { met: probability > 0, probability };
  }
  return evaluateEffectCondition(
    condition,
    state,
    getPreMasteryFrame(state, config, conditionEffects, contextVariables),
    0,
  );
}

function canMasteryEffectsAffectPayment(
  start: CraftingState,
  config: OptimizerConfig,
  entries: EffectMastery[],
): boolean {
  const active = getResolvedActiveBuffs(start, config);
  const activeTriggerNames = new Set<string>();
  const activePaymentBuffKeys = new Set<string>();
  const nonLiteralPaymentBuffs: BuffDefinition[] = [];

  let hasInterceptor = false;
  active.forEach((buff, key) => {
    const def = buff.definition;
    if (!def) return;
    if (getCraftingEffectInterceptors(def).length > 0) {
      hasInterceptor = true;
      return;
    }
    if (def.triggeredEffects?.length) {
      for (const block of def.triggeredEffects) {
        if (block?.trigger) activeTriggerNames.add(block.trigger);
      }
    }
    if (hasPaymentStats(def)) {
      activePaymentBuffKeys.add(key);
      if (!hasConstantActivePaymentStats(def)) {
        nonLiteralPaymentBuffs.push(def);
      }
    }
  });
  if (hasInterceptor) return true;

  for (const entry of entries) {
    if (entry.condition && entry.condition.kind !== 'chance') return true;
    for (const effect of entry.effects as TechniqueEffect[]) {
      if (effect.kind === 'createBuff') {
        const created = effect.buff;
        if (!created) return true;
        if (
          hasPaymentStats(created) ||
          getCraftingEffectInterceptors(created).length > 0 ||
          created.triggeredEffects?.length
        ) {
          return true;
        }
        const createdKey = normalizeBuffName(created.name);
        if (activePaymentBuffKeys.has(createdKey)) return true;
        if (
          activeTriggerNames.has(`stackGained.${created.name}`) ||
          activeTriggerNames.has(`stackLost.${created.name}`)
        ) {
          return true;
        }
        if (nonLiteralPaymentBuffs.length > 0) {
          for (const payDef of nonLiteralPaymentBuffs) {
            for (const key of PAYMENT_STAT_KEYS) {
              const scaling = payDef.stats?.[key];
              if (!scaling) continue;
              if (
                scaling.stat ||
                scaling.scaling ||
                scaling.customScaling ||
                scaling.multiplier ||
                scaling.additiveEqn
              ) {
                return true;
              }
              if (
                scaling.eqn &&
                scaling.eqn !== 'stacks >= 20' &&
                !/^\s*stacks\s*(>=|>|<=|<|===|==)\s*\d+\s*$/.test(scaling.eqn)
              ) {
                return true;
              }
            }
          }
        }
      } else if (effect.kind === 'completion') {
        if (
          activeTriggerNames.has('completionGained') ||
          nonLiteralPaymentBuffs.length > 0
        )
          return true;
      } else if (effect.kind === 'perfection') {
        if (
          activeTriggerNames.has('perfectionGained') ||
          nonLiteralPaymentBuffs.length > 0
        )
          return true;
      } else if (effect.kind === 'stability') {
        if (
          activeTriggerNames.has('stabilitySpent') ||
          activeTriggerNames.has('stabilityRestored') ||
          nonLiteralPaymentBuffs.length > 0
        )
          return true;
      } else if (effect.kind === 'pool') {
        if (
          activeTriggerNames.has('poolSpent') ||
          activeTriggerNames.has('poolRestored') ||
          nonLiteralPaymentBuffs.length > 0
        )
          return true;
      } else if (
        effect.kind === 'maxStability' ||
        effect.kind === 'cleanseToxicity'
      ) {
        if (nonLiteralPaymentBuffs.length > 0) return true;
      } else {
        return true;
      }
    }
  }
  return false;
}

/** Local payment integration only: these outcomes never enter the search tree. */
function expectedMasteryPayment(
  start: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  targetCompletion: number,
  targetPerfection: number,
  phase: ActionPhaseContext,
): EffectiveActionCosts | undefined {
  const entries = (skill.masteryEntries ?? []).filter(
    (entry) => entry.kind === 'effect' && Array.isArray(entry.effects),
  ) as EffectMastery[];
  if (
    !entries.some(
      (entry) =>
        entry.condition?.kind === 'chance' ||
        (entry.effects as TechniqueEffect[]).some(
          (effect) => effect.condition?.kind === 'chance',
        ),
    )
  ) {
    return undefined;
  }
  if (!canMasteryEffectsAffectPayment(start, config, entries)) {
    return undefined;
  }
  const literal = literalMasteryPayment(
    start,
    skill,
    config,
    conditionEffects,
    entries,
  );
  if (literal && !literal.projectBuffs) return literal.costs;
  let outcomes = [{ probability: 1, state: start }];
  for (const entry of entries) {
    // An entry's chance gates its entire block; nested chances are independent.
    let effectOutcomes: Array<{
      probability: number;
      effects: TechniqueEffect[];
    }> = [{ probability: 1, effects: [] }];
    for (const effect of entry.effects as TechniqueEffect[]) {
      if (effect.condition?.kind !== 'chance') {
        for (const outcome of effectOutcomes) outcome.effects.push(effect);
        continue;
      }
      const probability = Math.max(
        0,
        Math.min(1, effect.condition.percentage / 100),
      );
      effectOutcomes = effectOutcomes.flatMap((outcome) => [
        ...(probability < 1
          ? [
              {
                ...outcome,
                probability: outcome.probability * (1 - probability),
              },
            ]
          : []),
        ...(probability > 0
          ? [
              {
                probability: outcome.probability * probability,
                effects: [
                  ...outcome.effects,
                  { ...effect, condition: undefined },
                ],
              },
            ]
          : []),
      ]);
    }
    const next: typeof outcomes = [];
    for (const outcome of outcomes) {
      const condition = evaluateMasteryPhaseCondition(
        entry.condition,
        outcome.state,
        config,
        conditionEffects,
        phase.contextVariables,
      );
      if (!condition.met || condition.probability < 1) {
        next.push({
          state: outcome.state,
          probability:
            outcome.probability *
            (condition.met ? 1 - condition.probability : 1),
        });
      }
      if (!condition.met || condition.probability <= 0) continue;
      for (const effects of effectOutcomes) {
        const state =
          effects.effects.length === 0
            ? outcome.state
            : literal?.projectBuffs
              ? projectMasteryPaymentState(
                  outcome.state,
                  effects.effects,
                  config,
                )
              : applySkillTransition(
                  outcome.state,
                  masteryPhaseSkill(skill, effects.effects),
                  config,
                  conditionEffects,
                  targetCompletion,
                  targetPerfection,
                  {
                    ...phase,
                    successChance: 1,
                    masteryPhase: true,
                    barContributions: [],
                  },
                )!;
        next.push({
          state,
          probability:
            outcome.probability * condition.probability * effects.probability,
        });
      }
    }
    outcomes = next;
  }
  const costs = outcomes.map((outcome) => ({
    ...outcome,
    costs: calculateEffectiveActionCosts(
      outcome.state,
      skill,
      config.minStability,
      conditionEffects,
      config,
    ),
  }));
  const first = costs[0]?.costs;
  if (
    !first ||
    costs.every(
      ({ costs }) =>
        costs.qiCost === first.qiCost &&
        costs.stabilityCost === first.stabilityCost,
    )
  ) {
    return undefined;
  }
  return {
    qiCost: costs.reduce(
      (sum, outcome) => sum + outcome.probability * outcome.costs.qiCost,
      0,
    ),
    stabilityCost: costs.reduce(
      (sum, outcome) => sum + outcome.probability * outcome.costs.stabilityCost,
      0,
    ),
    requiredPostStability: first.requiredPostStability,
    stabilityOutcomes: costs.map((outcome) => ({
      cost: outcome.costs.stabilityCost,
      probability: outcome.probability,
    })),
  };
}

/** The game reads `canCrit` on completion effects only. */
function takesCrit(effect: { kind: string; canCrit?: boolean }): boolean {
  return effect.kind !== 'completion' || effect.canCrit !== false;
}

export function applySkill(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[] = [],
  targetCompletion = 0,
  currentCondition?: string,
  targetPerfection = 0,
  options: Pick<SkillGainOptions, 'successChance' | 'skipCanApplyCheck'> = {},
): CraftingState | null {
  setCritConversion(config.critConversion);
  if (
    !options.skipCanApplyCheck &&
    !canApplySkill(
      state,
      skill,
      config.minStability,
      config.maxToxicity || 0,
      currentCondition,
      conditionEffects,
      config.pillsPerRound || 1,
      config,
    )
  )
    return null;

  const prepared = prepareActionPhases(
    state,
    skill,
    config,
    conditionEffects,
    targetCompletion,
    targetPerfection,
    { ...options, currentCondition },
  );
  const next = applySkillTransition(
    prepared.state,
    skill,
    config,
    conditionEffects,
    targetCompletion,
    targetPerfection,
    prepared.context,
  );
  if (next) {
    appliedActionInputs.set(next, {
      state,
      skill,
      config,
      conditionEffects,
      currentCondition,
      successChance: options.successChance,
    });
  }
  return next;
}

/** Shared setup, success capture and effect-mastery preparation for execution
 * and companion previews. Only the final technique phase may be preview-only. */
function prepareActionPhases(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[],
  targetCompletion: number,
  targetPerfection: number,
  options: SkillGainOptions,
): { state: CraftingState; context: ActionPhaseContext } {
  const contextVariables = gainContextVariables(options, config);
  const existingBuffNames = getResolvedActiveBuffs(state, config);
  const hasMasteryEffects =
    skill.masteryEntries?.some((entry) => entry.kind === 'effect') ?? false;
  const paysSetup = Boolean(
    skill.buffCost || skill.toxicityCost || skill.dropletCost,
  );
  let successChance = options.successChance;
  let working = paysSetup
    ? state.copy({
        toxicity: state.toxicity + (skill.toxicityCost ?? 0),
        qiDroplets: Math.max(0, state.qiDroplets - (skill.dropletCost ?? 0)),
      })
    : state;
  const context: ActionPhaseContext = {
    critActionId:
      skill.actionKind === 'item'
        ? undefined
        : nextCritActionId(existingBuffNames),
    includeExpectedValue: options.includeExpectedValue,
    existingBuffNames,
    successChance,
    barStart: state,
    barContributions: [],
    nativeSource: working,
    currentCondition: options.currentCondition,
    contextVariables,
  };
  if (skill.buffCost) {
    const owner = existingBuffNames.get(skill.buffCost.buffName);
    if (owner) {
      working = applySkillTransition(
        working,
        masteryPhaseSkill(skill, [
          {
            kind: 'consumeBuff',
            buff: owner.definition ?? {
              name: owner.name,
              canStack: true,
              effects: [],
            },
            stacks: {
              value: skill.buffCost.consumeAll
                ? owner.stacks
                : (skill.buffCost.amount ?? 0),
            },
          },
        ]),
        config,
        conditionEffects,
        targetCompletion,
        targetPerfection,
        { ...context, successChance: 1, masteryPhase: true },
      )!;
      context.stabilityProjection = masteryStabilityProjections.get(working);
    }
  }
  // Runtime captures success after setup payment/listeners, before masteries.
  if (successChance === undefined && (paysSetup || hasMasteryEffects)) {
    const initialVars = buildPreMasteryActionVariables(
      working,
      config,
      conditionEffects,
      getHarmonyStatModifiers(working.harmonyData, config.craftingType),
    );
    successChance =
      skill.actionKind === 'item'
        ? 1
        : Math.max(
            0,
            Math.min(
              1,
              (skill.successChance ?? 1) + initialVars.successChanceBonus,
            ),
          );
  }
  context.successChance = successChance;
  const paymentCosts = expectedMasteryPayment(
    working,
    skill,
    config,
    conditionEffects,
    targetCompletion,
    targetPerfection,
    context,
  );
  // Mastery effects use the same effect transition, but never pay again, tick
  // buffs, roll the technique's success, advance time, or resolve harmony.
  for (const entry of skill.masteryEntries ?? []) {
    if (entry.kind !== 'effect' || !Array.isArray(entry.effects)) continue;
    const condition = evaluateMasteryPhaseCondition(
      entry.condition,
      working,
      config,
      conditionEffects,
      contextVariables,
    );
    if (!condition.met || condition.probability <= 0) continue;
    const phaseSkill = masteryPhaseSkill(
      skill,
      entry.effects as TechniqueEffect[],
    );
    working = applySkillTransition(
      working,
      phaseSkill,
      config,
      conditionEffects,
      targetCompletion,
      targetPerfection,
      { ...context, successChance: condition.probability, masteryPhase: true },
    )!;
    context.stabilityProjection = masteryStabilityProjections.get(working);
  }
  // Keep HEAD's expected-stack approximation for future turns. Only the
  // current payment uses realized costs, rounded before probability mixing.
  context.paymentCosts = paymentCosts;
  return { state: working, context };
}

function applySkillTransition(
  state: CraftingState,
  skill: SkillDefinition,
  config: OptimizerConfig,
  conditionEffects: ConditionEffect[] = [],
  targetCompletion: number = 0,
  targetPerfection: number = 0,
  phase: ActionPhaseContext,
): CraftingState | null {
  const maxToxicity = config.maxToxicity || 0;
  const resolvedActiveBuffs = getResolvedActiveBuffs(state, config);

  const isItemAction = skill.actionKind === 'item';
  const consumesTurn = skill.consumesTurn ?? !isItemAction;
  const nextStep = state.step + (consumesTurn ? 1 : 0);
  let qiCap = getEffectiveMaxPool(state, config, resolvedActiveBuffs);
  const clampQi = (value: number): number =>
    Math.max(0, Math.min(qiCap, value));

  const effectiveCosts =
    (phase.masteryPhase
      ? { qiCost: 0, stabilityCost: 0, requiredPostStability: 0 }
      : phase.paymentCosts) ??
    calculateEffectiveActionCosts(
      state,
      skill,
      config.minStability,
      conditionEffects,
      config,
    );

  // Buffs created mid-technique must affect only the applications after them.
  const orderedNumeric = hasEffectInterceptors(resolvedActiveBuffs);
  const orderedEffects =
    (orderedNumeric ||
      needsOrderedCritBars(resolvedActiveBuffs) ||
      skillCreatesOrderedBuff(skill)) &&
    !!skill.effects?.length;
  const newBuffs = new Map(resolvedActiveBuffs);
  let buffRevision = 0;
  const initialCritBuffs = getImmutableCritBuffSummary(resolvedActiveBuffs);
  let mayHaveCritCycles = initialCritBuffs.hasCycle;
  let mayHaveCritMechanics = initialCritBuffs.hasMechanics;
  const readBarCritInputs = (
    variables: Readonly<ScalingVariables>,
    actionId?: number,
  ) => {
    if (!mayHaveCritMechanics)
      return {
        chance: variables.critchance,
        overcrit: variables.overcrit,
        growth: 0,
      };
    if (mayHaveCritCycles && actionId !== undefined) buffRevision++;
    return barCritInputs(variables, newBuffs, actionId);
  };
  let certainApplication = true;
  const evaluation = buildActionEvaluationFrame(
    state,
    skill,
    config,
    conditionEffects,
    !phase.masteryPhase,
    phase.contextVariables,
  );
  const gains: SkillGains =
    orderedEffects ||
    (!skill.isDisciplinedTouch &&
      skill.effects?.length &&
      skill.effects.every(
        (effect) => effect.kind === 'createBuff' && !effect.condition,
      ))
      ? { completion: 0, perfection: 0, stability: 0 }
      : calculateSkillGainsWithFrame(
          state,
          skill,
          config,
          conditionEffects,
          {
            includeExpectedValue: phase.includeExpectedValue,
            successChance: phase.successChance,
            stabilityCost: effectiveCosts.stabilityCost,
            currentCondition: phase.currentCondition,
          },
          evaluation,
        );
  // Authoritative stability effects apply individually below, not as a net
  // prefolded gain. Scalar compatibility still uses its aggregate fallback.
  if (skill.effects?.length) gains.stability = 0;

  // Action-level scaling variables (carry the 0.7.10 boost stats). Pure over
  // the pre-action state, so they are built up front and shared by the cost
  // restore, technique effects, and buff effects below.
  const actionMasteryUpgrades = evaluation.mastery.upgrades;
  const actionVars: ScalingVariables = {
    ...evaluation.variables,
    step: state.step,
    harmony: state.harmony,
  };
  if (phase.critActionId !== undefined)
    actionVars.critActionId = phase.critActionId;

  const actionSuccessChance =
    phase.successChance ??
    (isItemAction
      ? 1
      : Math.max(
          0,
          Math.min(
            1,
            (skill.successChance ?? 1) + actionVars.successChanceBonus,
          ),
        ));

  const effectiveQiCost = effectiveCosts.qiCost;
  let effectiveStabilityCost = effectiveCosts.stabilityCost;
  const stabilityProjection = new StabilityProjection(
    state.stability,
    state.stabilityPenalty,
    phase.stabilityProjection,
  );
  if (!orderedNumeric)
    stabilityProjection.pay(
      effectiveStabilityCost,
      effectiveCosts.stabilityOutcomes,
    );

  // Calculate new resource values
  let newQi = orderedNumeric ? state.qi : clampQi(state.qi - effectiveQiCost);
  // 0.7.7+ trigger amounts: the runtime fires `poolSpent` when the cost is
  // paid and `poolRestored` when a restore lands, each with the actual delta.
  const qiSpentByCost = Math.max(0, state.qi - newQi);
  let qiRestoredBySkill: number | undefined;
  const hasExplicitPoolEffect =
    Array.isArray(skill.effects) &&
    skill.effects.some((effect) => effect?.kind === 'pool');
  if (
    !orderedNumeric &&
    !hasExplicitPoolEffect &&
    skill.restoresQi &&
    skill.qiRestore &&
    skill.qiRestore > 0
  ) {
    const qiBeforeRestore = newQi;
    // 0.7.10: pool restores go through the runtime's applyPool, which applies
    // the Qi Boost stat to positive amounts.
    newQi = clampQi(
      newQi + applyGainBoost(skill.qiRestore, actionVars.qiBoost),
    );
    qiRestoredBySkill = Math.max(0, newQi - qiBeforeRestore);
  }

  // Handle max stability using game's penalty system:
  // 1. Apply standard decay of 1 per turn (unless skill prevents it)
  // 2. Apply any direct max stability change from the skill effect
  // 3. Apply any full restore effect
  let newStabilityPenalty = state.stabilityPenalty;

  // 0.7.8 Illume Crucible seal: decay is forced every action and all
  // restoration is dropped while a sealed buff is held (runtime
  // `(!i.noMaxStabilityLoss||E7o(e))&&t.stabilityPenalty++` and `D7o`).
  const maxStabilitySealed = hasSealedMaxStabilityBuff(state.buffs);

  // Cap penalty at initial max stability
  newStabilityPenalty = Math.min(
    newStabilityPenalty,
    state.initialMaxStability,
  );

  // Apply max stability changes from skill
  if (skill.maxStabilityChange && !orderedNumeric) {
    // Negative changes to max stability increase the penalty
    // Positive changes decrease the penalty (restore max stability)
    // A sealed max stability drops positive (restoring) changes entirely.
    const effectiveMaxStabilityChange =
      maxStabilitySealed && skill.maxStabilityChange > 0
        ? 0
        : skill.maxStabilityChange;
    newStabilityPenalty = Math.min(
      state.initialMaxStability,
      Math.max(0, newStabilityPenalty - effectiveMaxStabilityChange),
    );
    stabilityProjection.change(0, -effectiveMaxStabilityChange);
  }

  if (skill.restoresMaxStabilityToFull && !maxStabilitySealed) {
    newStabilityPenalty = 0;
    stabilityProjection.restoreMaximum();
  }

  // Calculate new stability (current stability, not max)
  let newStability =
    state.stability -
    (orderedNumeric ? 0 : effectiveStabilityCost) +
    gains.stability;
  if (!skill.effects?.length) {
    if (actionSuccessChance < 1 && skill.stabilityGain !== 0) {
      const realized = calculateSkillGainsWithFrame(
        state,
        skill,
        config,
        conditionEffects,
        { successChance: 1, currentCondition: phase.currentCondition },
        evaluation,
      ).stability;
      stabilityProjection.changeExpectedTechnique(
        gains.stability,
        realized,
        actionSuccessChance,
      );
    } else stabilityProjection.change(gains.stability);
  }

  // Stability can overdraw and exceed its ceiling until turn cleanup. Qi's
  // immediate clamp above is intentionally different.

  // Handle toxicity for alchemy crafting
  let newToxicity = state.toxicity;
  // Apply toxicity cleanse
  if (gains.toxicityCleanse && gains.toxicityCleanse > 0) {
    newToxicity = Math.max(0, newToxicity - gains.toxicityCleanse);
  }

  // Decrement existing buff durations
  let newControlBuffTurns =
    consumesTurn && state.controlBuffTurns > 0
      ? state.controlBuffTurns - 1
      : state.controlBuffTurns;
  let newIntensityBuffTurns =
    consumesTurn && state.intensityBuffTurns > 0
      ? state.intensityBuffTurns - 1
      : state.intensityBuffTurns;

  // Disciplined Touch consumes all active buffs after using them for gains
  if (skill.isDisciplinedTouch) {
    newControlBuffTurns = 0;
    newIntensityBuffTurns = 0;
  }

  // Apply NEW buffs from this skill (active next turn)
  let newControlBuffMultiplier = state.controlBuffMultiplier;
  let newIntensityBuffMultiplier = state.intensityBuffMultiplier;

  if (skill.buffType === BuffType.CONTROL) {
    newControlBuffTurns = skill.buffDuration;
    if (skill.buffMultiplier && skill.buffMultiplier !== 1.0) {
      newControlBuffMultiplier = skill.buffMultiplier;
    } else if (config.defaultBuffMultiplier) {
      newControlBuffMultiplier = config.defaultBuffMultiplier;
    }
  } else if (skill.buffType === BuffType.INTENSITY) {
    newIntensityBuffTurns = skill.buffDuration;
    if (skill.buffMultiplier && skill.buffMultiplier !== 1.0) {
      newIntensityBuffMultiplier = skill.buffMultiplier;
    } else if (config.defaultBuffMultiplier) {
      newIntensityBuffMultiplier = config.defaultBuffMultiplier;
    }
  }

  // Update cooldowns
  const newCooldowns = new Map<string, number>();
  if (consumesTurn) {
    state.cooldowns.forEach((turns, key) => {
      if (turns > 1) {
        newCooldowns.set(key, turns - 1);
      }
    });
    if (!isItemAction && skill.cooldown && skill.cooldown > 0) {
      newCooldowns.set(skill.key, skill.cooldown);
    }
  } else {
    state.cooldowns.forEach((turns, key) => {
      if (turns > 0) {
        newCooldowns.set(key, turns);
      }
    });
  }

  // Update stack-based buffs
  const newItems = new Map(state.items);

  if (isItemAction) {
    const itemKey = normalizeBuffName(skill.itemName || skill.key);
    const currentCount = newItems.get(itemKey) ?? 0;
    if (currentCount <= 1) {
      newItems.delete(itemKey);
    } else {
      newItems.set(itemKey, currentCount - 1);
    }
  }

  // Process per-turn buff effects (game's doExecuteBuff runs after technique)
  let buffCompletion = 0;
  let buffPerfection = 0;
  /**
   * Ordered buff bar contributions, appended after the technique's own effects.
   *
   * The runtime executes buffs after the technique resolves, and each of their
   * completion/perfection applications goes through the same appliers, so it
   * fires the Eccentric Decree `onBarChange` hook too.
   */
  const recordBarChanges = needsBarContributions(config);
  const buffBarContributions: BarContribution[] = [];
  let buffStabilityDelta = 0;
  let buffToxicityDelta = 0;
  let buffMaxStabilityDelta = 0;
  // Without maxpool buffs the helper never reads state; avoid a dead copy.
  qiCap = buffsCanChangeMaxPool(newBuffs)
    ? getEffectiveMaxPool(
        state.copy({
          qi: newQi,
          stability: newStability,
          stabilityPenalty: newStabilityPenalty,
          toxicity: newToxicity,
          buffs: newBuffs,
        }),
        config,
        newBuffs,
      )
    : Math.max(1, config.maxQi);

  const upsertBuffFromDefinition = (
    definition: BuffDefinition | undefined,
    stacksDelta: number,
    seedVariables?: ScalingVariables,
  ): void => {
    const gained = upsertBuffIntoMap(
      newBuffs,
      definition,
      stacksDelta,
      seedVariables,
    );
    buffRevision++;
    if (definition?.critCycle) mayHaveCritCycles = true;
    if (definition?.critCycle || definition?.overcritChainGrowth)
      mayHaveCritMechanics = true;
    // Listeners created during the action must participate in later dispatches.
    // Removal can conservatively leave this true; the live-map loop checks it.
    if (definition?.triggeredEffects?.length) canDispatchBuffTriggers = true;
    if (gained !== undefined && definition)
      dispatchBuffTriggers(`stackGained.${definition.name}`, gained);
  };

  const adjustExistingBuffStacks = (
    buffKey: string,
    stacksDelta: number,
  ): void => {
    const existing = newBuffs.get(buffKey);
    if (!existing || !Number.isFinite(stacksDelta)) return;

    if (stacksDelta >= 0) {
      upsertBuffFromDefinition(existing.definition, stacksDelta);
      return;
    }
    const removal = Math.floor(-stacksDelta);
    const lost = Math.min(existing.stacks, removal);
    const nextStacks = existing.stacks - removal;
    buffRevision++;
    if (nextStacks > 0) {
      newBuffs.set(buffKey, { ...existing, stacks: Math.floor(nextStacks) });
    } else {
      newBuffs.delete(buffKey);
    }
    if (lost > 0)
      dispatchBuffTriggers(
        `stackLost.${existing.definition?.name ?? existing.name}`,
        lost,
      );
  };

  const modifyBuffGroup = (
    group: string | undefined,
    mode: string | undefined,
    amount: number,
  ): void => {
    let targets = Array.from(newBuffs.entries()).filter(
      ([, buff]) =>
        buff.definition?.buffType === group || buff.definition?.name === group,
    );
    if (mode === 'highest' || mode === 'lowest') {
      targets = targets.length
        ? [
            targets.reduce((best, candidate) =>
              (
                mode === 'highest'
                  ? candidate[1].stacks > best[1].stacks
                  : candidate[1].stacks < best[1].stacks
              )
                ? candidate
                : best,
            ),
          ]
        : [];
    }
    // No stock effect selects a random member. A multi-target random mutation
    // needs persistent probabilistic buff states, not fractional stack floors.
    if (mode === 'random' && targets.length > 1) return;
    for (const [key, target] of targets) {
      if (amount < 0) adjustExistingBuffStacks(key, amount);
      else upsertBuffFromDefinition(target.definition, amount);
    }
  };

  // 0.7.7+ triggered buff effects (the runtime `_6` dispatcher). The runtime
  // fires triggers as each change lands - cost payment, technique
  // applications, then per-turn buff effects - so dispatches below run after
  // the technique effects and the buff fold re-reads the mutated state.
  const triggerBuffsPresent = hasTriggeredEffectBuffs(newBuffs);
  let canDispatchBuffTriggers = triggerBuffsPresent;
  let activeTriggers: Set<string> | undefined;
  let runningCompletion = state.completion;
  let runningPerfection = state.perfection;
  let buffHarmonyMods: ReturnType<typeof getHarmonyStatModifiers> | undefined;
  let buffActionFrame:
    | {
        revision: number;
        qi: number;
        stability: number;
        completion: number;
        perfection: number;
        critRefreshed: boolean;
        variables: ScalingVariables;
      }
    | undefined;

  let unaliasedVariables: ScalingVariables | undefined;
  // D4i/SC build a fresh wp entity frame, not the technique's mastery/refine
  // frame. Refresh crit stats after earlier effects mutate buffs/internal state.
  // Other buff scaling retains the established intra-turn approximation.
  const buildBuffActionVariables = (
    needCritRefresh = true,
  ): ScalingVariables => {
    const stability = newStability + buffStabilityDelta;
    if (
      buffActionFrame?.revision === buffRevision &&
      buffActionFrame.qi === newQi &&
      buffActionFrame.stability === stability &&
      buffActionFrame.completion === runningCompletion &&
      buffActionFrame.perfection === runningPerfection &&
      (buffActionFrame.critRefreshed || !needCritRefresh)
    )
      return buffActionFrame.variables;
    // Build from preMasteryVariables so technique mastery bonuses (% control,
    // % intensity, critchance, critmultiplier) never leak into buff/trigger scopes.
    let variables: ScalingVariables;
    if (buffRevision > 0) {
      if (!unaliasedVariables) {
        const cleared: ScalingVariables = { ...evaluation.preMasteryVariables };
        clearBuffScalingVariables(state.buffs, cleared);
        unaliasedVariables = { ...cleared };
      }
      variables = { ...unaliasedVariables };
    } else {
      variables = { ...evaluation.preMasteryVariables };
    }
    // Re-alias live buffs before the core values so a lowercase alias can never
    // replace a real bar or resource variable.
    if (buffRevision > 0) injectBuffScalingVariables(newBuffs, variables);
    Object.assign(variables, {
      pool: newQi,
      maxpool: qiCap,
      stability,
      maxstability: state.initialMaxStability,
      toxicity: newToxicity,
      maxtoxicity: config.maxToxicity || 0,
      step: state.step,
      harmony: state.harmony,
      completion: runningCompletion,
      perfection: runningPerfection,
      critchance: state.critChance,
      critmultiplier: state.critMultiplier,
      overcrit: state.overcrit,
      overcritCapBonus: state.overcritCapBonus,
      refinementCritChance: state.refinementCritChance,
    });
    if (
      runningCompletion !== state.completion ||
      runningPerfection !== state.perfection
    ) {
      const compTarget = targetCompletion || config.targetCompletion || 0;
      const perfTarget = targetPerfection || config.targetPerfection || 0;
      const compInfo =
        compTarget > 0
          ? getBonusAndChance(runningCompletion, compTarget)
          : { guaranteed: 0, bonusChance: 0 };
      const perfInfo =
        perfTarget > 0
          ? getBonusAndChance(runningPerfection, perfTarget)
          : { guaranteed: 0, bonusChance: 0 };
      Object.assign(
        variables,
        buildProgressPercentageVariables(compInfo, perfInfo),
      );
    }
    // Avoid copying the technique id only to strip it before later wide-frame
    // spreads. Raw buff aliases still need stripping.
    if ('critActionId' in variables) delete variables.critActionId;
    // Every caller copies this snapshot before adding owner/payload variables.
    buffActionFrame = {
      revision: buffRevision,
      qi: newQi,
      stability,
      completion: runningCompletion,
      perfection: runningPerfection,
      critRefreshed: needCritRefresh,
      variables,
    };
    if (!needCritRefresh) {
      return variables;
    }
    buffHarmonyMods ??= getHarmonyStatModifiers(
      state.harmonyData,
      config.craftingType,
    );
    const buffs = newBuffs.entries();
    for (let entry = buffs.next(); !entry.done; entry = buffs.next()) {
      const [key, buff] = entry.value;
      if (isDerivedHarmonyBuff(state, config, key, buff)) continue;
      const stats = buff.definition ? getLocalCritStats(buff.definition) : [];
      // Raw buff aliases may overwrite a base channel before the generic fold.
      if (stats === null || (buff.stacks > 0 && critStatKeys.has(key))) {
        const plain = buildPreMasteryActionVariables(
          state.copy({
            buffs: newBuffs,
            qi: newQi,
            stability: newStability + buffStabilityDelta,
          }),
          config,
          conditionEffects,
          buffHarmonyMods,
        );
        for (const stat of CRIT_STAT_KEYS) variables[stat] = plain[stat];
        return variables;
      }
      if (!stats.length) continue;
      const stacks = variables.stacks;
      variables.stacks = buff.stacks;
      for (const [stat, scaling] of stats) {
        if (Number.isFinite(variables[stat]))
          variables[stat] += evaluateScaling(scaling, variables, 0);
      }
      variables.stacks = stacks;
    }
    variables.critchance += buffHarmonyMods.critChanceBonus;
    return variables;
  };

  const dispatchBuffTriggers = (
    trigger: CraftingBuffTrigger,
    amount: number,
    percentGained: number = 0,
    payload: Record<string, number> = {},
  ): void => {
    if (!canDispatchBuffTriggers) return;
    if (
      !Number.isFinite(amount) ||
      (amount <= 0 &&
        trigger !== 'poolRestored' &&
        trigger !== 'poolSpent' &&
        trigger !== 'stabilityRestored' &&
        trigger !== 'stabilitySpent' &&
        trigger !== 'actionResolved' &&
        trigger !== 'actionFailed' &&
        !trigger.startsWith('stackLost.'))
    ) {
      return;
    }
    for (const [buffKey, buff] of Array.from(newBuffs.entries())) {
      const blocks = buff.definition?.triggeredEffects;
      if (
        !blocks?.some((block) => block.trigger === trigger) ||
        !newBuffs.get(buffKey) ||
        (newBuffs.get(buffKey)?.stacks ?? 0) <= 0
      ) {
        continue;
      }
      const guardKey = `${trigger}:${buffKey}`;
      activeTriggers ??= new Set<string>();
      if (activeTriggers.has(guardKey)) continue;
      activeTriggers.add(guardKey);
      // The runtime builds a fresh frame per listener, so an earlier
      // listener's stack changes are visible to later ones.
      const scope: ScalingVariables = {
        ...buildBuffActionVariables(),
        roomEffectiveness: 0,
        stability: newStability + buffStabilityDelta,
        pool: newQi,
        maxpool: qiCap,
        toxicity: newToxicity,
        maxtoxicity: config.maxToxicity || 0,
        ...buff.definition?.additionalVariables,
        ...buff.internalState,
        stacks: buff.stacks,
        amount,
        percentGained,
        ...payload,
      };
      for (const block of blocks) {
        if (block.trigger !== trigger) {
          continue;
        }
        for (const effect of block.effects ?? []) {
          if (effect) executeBuffEffect(effect, buffKey, scope);
        }
      }
      activeTriggers.delete(guardKey);
    }
  };

  const applyPoolChange = (amount: number): void => {
    const before = newQi;
    newQi = clampQi(newQi + amount);
    // u7c dispatches the realized delta, including zero, in the requested
    // direction. Keep spend/restoration event counts even at a pool bound.
    dispatchBuffTriggers(
      amount < 0 ? 'poolSpent' : 'poolRestored',
      amount < 0 ? before - newQi : newQi - before,
    );
  };

  let techniqueMaxStabilityDelta = 0;
  const techniqueProgress: LiveProgress = {
    completion: state.completion,
    perfection: state.perfection,
    stability: state.stability - effectiveStabilityCost,
  };
  // The nonordered path has no cycles; do not tick one merely by building a frame.
  const techniqueCritFactor = orderedNumeric
    ? 1
    : mayHaveCritMechanics
      ? expectedBarCrit(actionVars, newBuffs)
      : calculateExpectedCritMultiplier(
          actionVars.critchance,
          actionVars.critmultiplier,
          actionVars.overcrit,
          actionVars.overcritCapBonus,
        );
  const canNormalizeInertBars = !Array.from(newBuffs.values()).some((owner) =>
    getCraftingEffectInterceptors(owner.definition).some((interceptor) => {
      if (interceptor.legacyPreventionLimit !== undefined)
        return (
          (owner.internalState?.preventedStabilityLosses ?? 0) <
          interceptor.legacyPreventionLimit
        );
      // Exhausted Han is inert, just as the legacy replay representation was.
      if (
        owner.definition?.additionalVariables?.preventionLimit !== undefined &&
        (owner.internalState?.preventedStabilityLosses ?? 0) >=
          owner.definition.additionalVariables.preventionLimit
      )
        return false;
      return interceptor.effects?.length;
    }),
  );
  const interceptorGuards = new Set<string>();
  const interceptResource = (
    kind: string,
    amount: number,
    certain = certainApplication,
    variables = actionVars,
  ): number =>
    !orderedNumeric
      ? amount
      : interceptCraftingAmount(
          newBuffs,
          kind,
          amount,
          'resource',
          state,
          variables,
          certain,
          isItemAction ? undefined : skill.type,
          executeBuffEffect,
          interceptorGuards,
          techniqueProgress,
        );
  let inertBarScales: { completion: number; perfection: number } | undefined;
  const applyTechniqueNumeric = (
    effect: TechniqueEffect,
    factor: number,
    conditionProbability: number,
  ): void => {
    let raw = evaluateScalingWithMasteryUpgrades(
      effect.amount,
      actionMasteryUpgrades,
      actionVars,
      0,
    );
    const uninterceptedRaw = raw;
    if (
      (effect.kind === 'completion' || effect.kind === 'perfection') &&
      raw < 0 &&
      (effect.amount?.value ?? 0) > 0
    )
      raw = 0;
    if (!isItemAction)
      raw = interceptCraftingAmount(
        newBuffs,
        effect.kind,
        raw,
        'technique',
        state,
        actionVars,
        certainApplication && factor === 1,
        skill.type,
        executeBuffEffect,
        interceptorGuards,
        techniqueProgress,
      );
    if (effect.kind === 'stability' && raw < 0)
      raw = appliedStabilityAmount(raw, actionVars);
    const pricedRaw = raw;
    raw = interceptResource(
      effect.kind,
      raw,
      certainApplication && factor === 1,
    );
    if (effect.kind === 'stability' && pricedRaw < 0 && raw === 0) return;
    const isBar = effect.kind === 'completion' || effect.kind === 'perfection';
    const critInputs =
      raw > 0 && isBar && takesCrit(effect)
        ? readBarCritInputs(actionVars, phase.critActionId)
        : undefined;
    const crit =
      phase.includeExpectedValue === false
        ? 1
        : critInputs
          ? calculateExpectedCritMultiplier(
              critInputs.chance,
              actionVars.critmultiplier,
              critInputs.overcrit,
              actionVars.overcritCapBonus,
              critInputs.growth,
            )
          : 1;
    const application = prepareNumericApplication(
      effect.kind,
      raw > 0 && isBar ? raw * crit : raw,
      isBar
        ? { ...actionVars, completionBoost: 0, perfectionBoost: 0 }
        : actionVars,
    );
    if (isBar && application.amount > 0) {
      const boost =
        effect.kind === 'completion'
          ? actionVars.completionBoost
          : actionVars.perfectionBoost;
      if (Number.isFinite(boost))
        application.amount = application.realizedAmount *= 1 + boost / 100;
    }
    const amount = application.amount * factor;
    if (isBar) {
      const completion = effect.kind === 'completion';
      const before = completion ? runningCompletion : runningPerfection;
      let eventAmount = amount;
      if (
        triggerBuffsPresent &&
        canNormalizeInertBars &&
        raw === uninterceptedRaw
      ) {
        if (!inertBarScales) {
          // Use the resolved buffs so hydrated listener definitions count.
          const reference = calculateUninterceptedSkillGains(
            state.copy({ buffs: resolvedActiveBuffs }),
            skill,
            config,
            conditionEffects,
            {
              includeExpectedValue: phase.includeExpectedValue,
              successChance: actionSuccessChance,
              stabilityCost: effectiveStabilityCost,
              currentCondition: phase.currentCondition,
            },
            evaluation,
            phase.critActionId,
          );
          const totals = { completion: 0, perfection: 0 };
          for (const contribution of reference.barContributions ?? [])
            totals[contribution.bar] += contribution.amount;
          inertBarScales = {
            completion: totals.completion
              ? reference.completion / totals.completion
              : 0,
            perfection: totals.perfection
              ? reference.perfection / totals.perfection
              : 0,
          };
        }
        // Match the established EV listener allocation when this companion
        // neither intercepts the application nor changes prevention/gates.
        if (!skill.isDisciplinedTouch)
          eventAmount =
            raw *
            conditionProbability *
            inertBarScales[completion ? 'completion' : 'perfection'];
      }
      // Retain uncapped overflow and fractional expected listener amounts.
      // Aggregate expected progress is floored/capped in expectedBarGain below.
      if (completion) {
        gains.completion += amount;
        runningCompletion += eventAmount;
        techniqueProgress.completion +=
          application.realizedAmount * conditionProbability;
      } else {
        gains.perfection += amount;
        runningPerfection += eventAmount;
        techniqueProgress.perfection +=
          application.realizedAmount * conditionProbability;
      }
      if (recordBarChanges && amount !== 0)
        gains.barContributions = [
          ...(gains.barContributions ?? []),
          { bar: completion ? 'completion' : 'perfection', amount },
        ];
      if (eventAmount > 0)
        dispatchBuffTriggers(
          completion ? 'completionGained' : 'perfectionGained',
          eventAmount,
          computeTriggerPercentGained(
            eventAmount,
            before + eventAmount,
            completion ? targetCompletion : targetPerfection,
          ),
        );
      if (
        raw > 0 &&
        certainApplication &&
        factor === 1 &&
        (critInputs?.chance ?? 0) >= 100
      )
        dispatchBuffTriggers(
          'crit',
          amount,
          computeTriggerPercentGained(
            amount,
            before + amount,
            completion ? targetCompletion : targetPerfection,
          ),
        );
    } else if (effect.kind === 'stability') {
      stabilityProjection.changeTechnique(
        application.realizedAmount,
        0,
        conditionProbability,
      );
      techniqueProgress.stability +=
        application.realizedAmount * conditionProbability;
      newStability += amount;
      gains.stability += amount;
      dispatchBuffTriggers(
        uninterceptedRaw < 0 ? 'stabilitySpent' : 'stabilityRestored',
        Math.abs(amount),
      );
    } else if (effect.kind === 'pool') {
      if (factor > 0) applyPoolChange(amount);
    } else if (effect.kind === 'maxStability') {
      const applied = maxStabilitySealed ? Math.min(0, raw) : raw;
      stabilityProjection.changeTechnique(0, -applied, conditionProbability);
      techniqueMaxStabilityDelta += applied * factor;
    } else if (effect.kind === 'cleanseToxicity') {
      newToxicity = Math.max(0, newToxicity - amount);
      gains.toxicityCleanse = (gains.toxicityCleanse ?? 0) + amount;
    }
  };
  if (orderedNumeric) {
    // A4i resets to wp after masteries for payment, keeping the technique id
    // but adding neither mastery crit nor refinementCritChance until effects.
    const paymentVars: ScalingVariables = {
      ...buildBuffActionVariables(),
      ...(phase.critActionId === undefined
        ? undefined
        : { critActionId: phase.critActionId }),
    };
    if (effectiveQiCost !== 0)
      applyPoolChange(
        interceptResource('pool', -effectiveQiCost, true, paymentVars),
      );
    const paymentCertain =
      effectiveCosts.stabilityOutcomes?.every((outcome) => outcome.cost > 0) ??
      true;
    const originalStabilityCost = effectiveStabilityCost;
    effectiveStabilityCost = -interceptResource(
      'stability',
      -effectiveStabilityCost,
      paymentCertain,
      paymentVars,
    );
    stabilityProjection.pay(
      effectiveStabilityCost,
      effectiveStabilityCost === originalStabilityCost
        ? effectiveCosts.stabilityOutcomes
        : undefined,
    );
    newStability -= effectiveStabilityCost;
    if (effectiveStabilityCost > 0)
      dispatchBuffTriggers('stabilitySpent', effectiveStabilityCost);
    if (
      !hasExplicitPoolEffect &&
      skill.restoresQi &&
      skill.qiRestore &&
      skill.qiRestore > 0
    )
      applyPoolChange(
        applyGainBoost(
          interceptResource('pool', skill.qiRestore),
          actionVars.qiBoost,
        ),
      );
    techniqueProgress.stability = stabilityProjection.meanStability();
    if (skill.maxStabilityChange) {
      const intercepted = interceptResource(
        'maxStability',
        skill.maxStabilityChange,
      );
      const applied = maxStabilitySealed
        ? Math.min(0, intercepted)
        : intercepted;
      stabilityProjection.change(0, -applied);
      newStabilityPenalty = Math.min(
        state.initialMaxStability,
        Math.max(0, newStabilityPenalty - applied),
      );
    }
  }
  stabilityProjection.beginTechnique(actionSuccessChance);
  if (skill.effects && skill.effects.length > 0) {
    for (const effect of skill.effects) {
      if (!effect) continue;
      const conditionResult = evaluateLiveProgressCondition(
        effect.condition,
        state,
        actionVars,
        0,
        techniqueProgress,
      );
      if (!conditionResult.met || conditionResult.probability <= 0) continue;
      const factor = actionSuccessChance * conditionResult.probability;
      if (factor <= 0) continue;
      const previousCertainty: boolean = certainApplication;
      certainApplication = previousCertainty && factor === 1;
      if (
        effect.kind === 'stability' ||
        (orderedEffects &&
          [
            'completion',
            'perfection',
            'stability',
            'pool',
            'maxStability',
            'cleanseToxicity',
          ].includes(effect.kind))
      ) {
        applyTechniqueNumeric(effect, factor, conditionResult.probability);
        certainApplication = previousCertainty;
        continue;
      }

      advanceTechniqueProgress(
        techniqueProgress,
        effect,
        actionVars,
        actionMasteryUpgrades,
        conditionResult.probability,
        takesCrit(effect) ? techniqueCritFactor : 1,
      );

      switch (effect.kind) {
        case 'pool': {
          // Runtime routes positive pool effects through applyPool, which
          // applies the 0.7.10 Qi Boost stat to the restored amount.
          const poolAmount = evaluateScalingWithMasteryUpgrades(
            effect.amount,
            actionMasteryUpgrades,
            actionVars,
            0,
          );
          applyPoolChange(
            applyGainBoost(poolAmount, actionVars.qiBoost) * factor,
          );
          break;
        }
        case 'maxStability':
          stabilityProjection.changeTechnique(
            0,
            -(maxStabilitySealed
              ? Math.min(
                  0,
                  evaluateScalingWithMasteryUpgrades(
                    effect.amount,
                    actionMasteryUpgrades,
                    actionVars,
                    0,
                  ),
                )
              : evaluateScalingWithMasteryUpgrades(
                  effect.amount,
                  actionMasteryUpgrades,
                  actionVars,
                  0,
                )),
            conditionResult.probability,
          );
          techniqueMaxStabilityDelta +=
            evaluateScalingWithMasteryUpgrades(
              effect.amount,
              actionMasteryUpgrades,
              actionVars,
              0,
            ) * factor;
          break;
        case 'createBuff': {
          const stacksToAdd =
            evaluateScalingWithMasteryUpgrades(
              effect.stacks,
              actionMasteryUpgrades,
              actionVars,
              1,
            ) * factor;
          const buffDef =
            isItemAction && skill.itemKind === 'pill' && effect.buff
              ? { ...effect.buff, buffType: 'Pill' }
              : effect.buff;
          upsertBuffFromDefinition(buffDef, stacksToAdd, actionVars);
          break;
        }
        case 'modifyBuffGroup':
          if (!isItemAction)
            modifyBuffGroup(
              effect.group,
              effect.mode,
              evaluateScalingWithMasteryUpgrades(
                effect.amount,
                actionMasteryUpgrades,
                actionVars,
                1,
              ) * factor,
            );
          break;
        case 'consumeBuff': {
          const buffKey = normalizeBuffName(effect.buff?.name);
          if (!buffKey) break;
          const stacksToConsume =
            evaluateScalingWithMasteryUpgrades(
              effect.stacks,
              actionMasteryUpgrades,
              actionVars,
              1,
            ) * factor;
          if (stacksToConsume > 0) {
            adjustExistingBuffStacks(buffKey, -Math.floor(stacksToConsume));
          }
          break;
        }
      }
      certainApplication = previousCertainty;
    }
  }

  if (orderedEffects) {
    // Match the legacy preview: cap the combined successful gain, then apply
    // the shared success probability once. Never discard overflow per effect.
    const expectedBarGain = (
      bar: 'completion' | 'perfection',
      cap: number | undefined,
    ): number => {
      const gain = safeFloor(techniqueProgress[bar] - state[bar]);
      const headroom =
        cap === undefined ? Infinity : Math.max(0, cap - state[bar]);
      return safeFloor(Math.min(gain, headroom) * actionSuccessChance);
    };
    gains.completion = expectedBarGain('completion', config.maxCompletion);
    gains.perfection = expectedBarGain('perfection', config.maxPerfection);
  }
  stabilityProjection.endTechnique();

  function executeBuffEffect(
    effect: BuffEffect,
    ownerBuffKey: string,
    scalingVars: ScalingVariables,
  ): void {
    const liveOwner = newBuffs.get(ownerBuffKey);
    if (!liveOwner) return;
    // E4i (Game.js:6510900) overlays owner state before EVERY effect. A stored
    // critActionId intentionally overrides even an interceptor caller's id.
    Object.assign(
      scalingVars,
      { roomEffectiveness: 0 },
      liveOwner.definition?.additionalVariables,
      liveOwner.internalState,
      { stacks: liveOwner.stacks },
    );
    const conditionResult = evaluateEffectCondition(
      effect.condition,
      state,
      effect.condition?.kind === 'stability'
        ? {
            ...scalingVars,
            stability: stabilityProjection.meanStability(),
            maxstability: state.initialMaxStability,
          }
        : scalingVars,
      liveOwner.stacks,
      true,
    );
    if (!conditionResult.met || conditionResult.probability <= 0) {
      return;
    }
    const conditionFactor = conditionResult.probability;
    // 0.7.10: the runtime pipes every bar/resource application through
    // appliers that scale positive amounts by the matching boost stat
    // (completionBoost / perfectionBoost / stabilityBoost / qiBoost).
    let raw = evaluateScalingWithMasteryUpgrades(
      effect.amount,
      actionMasteryUpgrades,
      scalingVars,
      0,
    );
    const uninterceptedRaw = raw;
    if (effect.kind === 'stability' && raw < 0)
      raw = appliedStabilityAmount(raw, scalingVars);
    const pricedRaw = raw;
    raw = interceptResource(
      effect.kind === 'changeToxicity' ? 'cleanseToxicity' : effect.kind,
      raw,
      certainApplication && conditionFactor === 1,
      scalingVars,
    );
    if (effect.kind === 'stability' && pricedRaw < 0 && raw === 0) return;
    const bar = effect.kind === 'completion' || effect.kind === 'perfection';
    const critInputs =
      bar && raw > 0 && takesCrit(effect)
        ? readBarCritInputs(scalingVars, scalingVars.critActionId)
        : undefined;
    if (critInputs && phase.includeExpectedValue !== false)
      raw *= calculateExpectedCritMultiplier(
        critInputs.chance,
        scalingVars.critmultiplier,
        critInputs.overcrit,
        scalingVars.overcritCapBonus,
        critInputs.growth,
      );
    const application = prepareNumericApplication(
      effect.kind,
      raw,
      scalingVars,
      conditionFactor,
    );
    const rawAmount = raw * conditionFactor;
    const amount = application.amount;
    const previousCertainty: boolean = certainApplication;
    certainApplication = previousCertainty && conditionFactor === 1;
    switch (effect.kind) {
      case 'completion':
        buffCompletion += amount;
        if (recordBarChanges && amount !== 0) {
          buffBarContributions.push({ bar: 'completion', amount });
        }
        // Buff bar applications fire the same runtime triggers as technique
        // applications (e.g. Illume Crucible's onStabilize completion feeds
        // True Bifang Flame's blaze).
        const completionBarAfter = runningCompletion + amount;
        // changeCompletion/changePerfection mutate progress for every sign, so
        // later buffs in the same pass read the moved bar.
        runningCompletion = completionBarAfter;
        if (canDispatchBuffTriggers && amount > 0) {
          const barAfter = completionBarAfter;
          dispatchBuffTriggers(
            'completionGained',
            amount,
            computeTriggerPercentGained(amount, barAfter, targetCompletion),
          );
        }
        if (raw > 0 && certainApplication && (critInputs?.chance ?? 0) >= 100)
          dispatchBuffTriggers(
            'crit',
            amount,
            computeTriggerPercentGained(
              amount,
              completionBarAfter,
              targetCompletion,
            ),
          );
        break;
      case 'perfection':
        buffPerfection += amount;
        if (recordBarChanges && amount !== 0) {
          buffBarContributions.push({ bar: 'perfection', amount });
        }
        const perfectionBarAfter = runningPerfection + amount;
        // changeCompletion/changePerfection mutate progress for every sign, so
        // later buffs in the same pass read the moved bar.
        runningPerfection = perfectionBarAfter;
        if (canDispatchBuffTriggers && amount > 0) {
          const barAfter = perfectionBarAfter;
          dispatchBuffTriggers(
            'perfectionGained',
            amount,
            computeTriggerPercentGained(amount, barAfter, targetPerfection),
          );
        }
        if (raw > 0 && certainApplication && (critInputs?.chance ?? 0) >= 100)
          dispatchBuffTriggers(
            'crit',
            amount,
            computeTriggerPercentGained(
              amount,
              perfectionBarAfter,
              targetPerfection,
            ),
          );
        break;
      case 'stability':
        stabilityProjection.change(
          application.realizedAmount,
          0,
          conditionFactor,
        );
        buffStabilityDelta += amount;
        if (canDispatchBuffTriggers) {
          dispatchBuffTriggers(
            uninterceptedRaw < 0 ? 'stabilitySpent' : 'stabilityRestored',
            Math.abs(amount),
          );
        }
        break;
      case 'pool':
        applyPoolChange(amount);
        break;
      case 'maxStability':
        stabilityProjection.change(
          0,
          -(maxStabilitySealed
            ? Math.min(0, rawAmount / conditionFactor)
            : rawAmount / conditionFactor),
          conditionFactor,
        );
        buffMaxStabilityDelta += amount;
        break;
      case 'changeToxicity':
        // Runtime `changeToxicity` does `stats.toxicity -= amount`: a positive
        // amount cleanses toxicity, a negative amount inflicts it.
        buffToxicityDelta -= amount;
        break;
      case 'negate':
        buffRevision++;
        newBuffs.delete(ownerBuffKey);
        dispatchBuffTriggers(
          `stackLost.${liveOwner.definition?.name ?? liveOwner.name}`,
          liveOwner.stacks,
        );
        break;
      case 'createBuff': {
        const stacksToAdd =
          evaluateScalingWithMasteryUpgrades(
            effect.stacks,
            actionMasteryUpgrades,
            scalingVars,
            1,
          ) * conditionFactor;
        if (stacksToAdd < 0)
          adjustExistingBuffStacks(
            normalizeBuffName(effect.buff?.name),
            stacksToAdd,
          );
        else upsertBuffFromDefinition(effect.buff, stacksToAdd, scalingVars);
        break;
      }
      case 'addStack': {
        const stackChange =
          evaluateScalingWithMasteryUpgrades(
            effect.stacks,
            actionMasteryUpgrades,
            scalingVars,
            1,
          ) * conditionFactor;
        if (stackChange !== 0) {
          adjustExistingBuffStacks(ownerBuffKey, stackChange);
        }
        break;
      }
      case 'modifyBuffGroup':
        modifyBuffGroup(
          effect.group,
          effect.mode,
          evaluateScalingWithMasteryUpgrades(
            effect.amount,
            actionMasteryUpgrades,
            scalingVars,
            1,
          ) * conditionFactor,
        );
        break;
      case 'setState': {
        // 0.7.7+ per-instance state writes (Azure Depths' per-action
        // `stored = max(0, stored - 1)` decay lives in `effects`).
        const stateKey = effect.key;
        if (!stateKey) break;
        const stateValue = evaluateScalingWithMasteryUpgrades(
          effect.value,
          actionMasteryUpgrades,
          scalingVars,
          0,
          true,
        );
        if (!Number.isFinite(stateValue)) break;
        const owner = newBuffs.get(ownerBuffKey);
        if (!owner) break;
        const nextInternalState: Record<string, number> = {
          ...(owner.internalState ?? {}),
        };
        const previousValue = nextInternalState[stateKey] ?? 0;
        nextInternalState[stateKey] =
          effect.mode === 'add' ? previousValue + stateValue : stateValue;
        for (const key of effect.keys ?? []) {
          nextInternalState[key] =
            effect.mode === 'add'
              ? (nextInternalState[stateKey] ?? 0) + stateValue
              : stateValue;
        }
        scalingVars[stateKey] = nextInternalState[stateKey];
        // The runtime iterates indexes here, not the key values.
        for (const index of Object.keys(effect.keys ?? [])) {
          scalingVars[index] = nextInternalState[index] ?? 0;
        }
        buffRevision++;
        newBuffs.set(ownerBuffKey, {
          ...owner,
          internalState: nextInternalState,
        });
        break;
      }
    }
    certainApplication = previousCertainty;
  }

  // Fire the cost/technique triggers before per-turn buff effects run,
  // matching the runtime order (costs, technique effects, then buff effects).
  if (phase.preview) {
    phase.previewGains = {
      ...gains,
      completion: gains.completion + buffCompletion,
      perfection: gains.perfection + buffPerfection,
      stability: gains.stability + buffStabilityDelta,
    };
    return state;
  }
  if (
    mayHaveCritCycles &&
    !orderedEffects &&
    (gains.completion > 0 || gains.perfection > 0)
  )
    readBarCritInputs(actionVars, phase.critActionId);
  if (triggerBuffsPresent) {
    if (!orderedNumeric) {
      if (qiSpentByCost > 0) {
        dispatchBuffTriggers('poolSpent', qiSpentByCost);
      }
      if (qiRestoredBySkill !== undefined) {
        dispatchBuffTriggers('poolRestored', qiRestoredBySkill);
      }
    }
    if (!orderedNumeric && effectiveStabilityCost > 0) {
      dispatchBuffTriggers('stabilitySpent', effectiveStabilityCost);
    }
    if (!orderedEffects) {
      if (!skill.effects?.length && gains.stability > 0) {
        dispatchBuffTriggers('stabilityRestored', gains.stability);
      }
      // Bar applications fire per application in runtime order; True Bifang
      // Flame keys blaze on the largest single-application percentGained.
      const triggerBarContributions =
        gains.barContributions && gains.barContributions.length > 0
          ? scaleBarContributions(
              gains.barContributions,
              gains.completion,
              gains.perfection,
            )
          : synthesizeBarContributions(gains.completion, gains.perfection);
      for (const contribution of triggerBarContributions) {
        if (contribution.amount <= 0) {
          continue;
        }
        if (contribution.bar === 'completion') {
          const barAfter = runningCompletion + contribution.amount;
          dispatchBuffTriggers(
            'completionGained',
            contribution.amount,
            computeTriggerPercentGained(
              contribution.amount,
              barAfter,
              targetCompletion,
            ),
          );
          runningCompletion = barAfter;
        } else {
          const barAfter = runningPerfection + contribution.amount;
          dispatchBuffTriggers(
            'perfectionGained',
            contribution.amount,
            computeTriggerPercentGained(
              contribution.amount,
              barAfter,
              targetPerfection,
            ),
          );
          runningPerfection = barAfter;
        }
      }
    }
  }

  if (!isItemAction && !phase.masteryPhase) {
    if (actionSuccessChance === 0) dispatchBuffTriggers('actionFailed', 0);
    dispatchBuffTriggers('actionResolved', 0, 0, {
      isRefinement: +(skill.type === 'refine'),
      succeeded: actionSuccessChance,
    });
  }

  if (consumesTurn) {
    for (const [buffKey] of Array.from(newBuffs.entries())) {
      // Triggered effects may have rewritten this buff's internal state
      // already this action, so read the live entry, not the snapshot.
      if (!phase.existingBuffNames.has(buffKey)) continue;
      const liveBuff = newBuffs.get(buffKey);
      if (!liveBuff?.definition) continue;
      const actionEffects: BuffEffect[] | undefined =
        skill.type === 'fusion'
          ? liveBuff.definition.onFusion
          : skill.type === 'refine'
            ? liveBuff.definition.onRefine
            : skill.type === 'stabilize'
              ? liveBuff.definition.onStabilize
              : skill.type === 'support'
                ? liveBuff.definition.onSupport
                : undefined;
      if (!actionEffects?.length && !liveBuff.definition.effects?.length)
        continue;
      const scalingVars: ScalingVariables = {
        ...buildBuffActionVariables(
          buffDefinitionMayReadCrit(liveBuff.definition),
        ),
        roomEffectiveness: 0,
        stability: newStability + buffStabilityDelta,
        maxstability: state.initialMaxStability,
        pool: newQi,
        maxpool: qiCap,
        toxicity: newToxicity,
        maxtoxicity: config.maxToxicity || 0,
        poolCostFlat: state.poolCostFlat,
        poolCostPercentage: state.poolCostPercentage,
        stabilityCostPercentage: state.stabilityCostPercentage,
        ...liveBuff.definition.additionalVariables,
        stacks: liveBuff.stacks,
      };
      // 0.7.7+ buffs read trigger-written internal state from their eqns
      // (e.g. True Bifang Flame's per-action payout scaling on `blaze`).
      if (liveBuff.internalState) {
        for (const [stateKey, stateValue] of Object.entries(
          liveBuff.internalState,
        )) {
          if (typeof stateValue === 'number' && Number.isFinite(stateValue)) {
            scalingVars[stateKey] = stateValue;
          }
        }
      }
      // Execute action-type-specific effects
      if (actionEffects) {
        for (const effect of actionEffects) {
          executeBuffEffect(effect, buffKey, scalingVars);
        }
      }
      for (const effect of liveBuff.definition.effects ?? []) {
        executeBuffEffect(effect, buffKey, scalingVars);
      }
    }

    // Runtime reducer bumps the step counter after every buff has executed and
    // only then grants the Turbid Qi stack, so the fresh stack surcharges the
    // *next* actions rather than this one.
    if (grantsTurbidQiStack(nextStep)) {
      const turbidQiKey = findTurbidQiBuffKey(newBuffs);
      if (turbidQiKey) {
        adjustExistingBuffStacks(turbidQiKey, 1);
      } else {
        upsertBuffFromDefinition(
          {
            name: 'Turbid Qi',
            canStack: true,
            stats: {
              poolCostFlat: {
                value: 1,
                stat: undefined,
                scaling: 'stacks',
              },
            },
            effects: [],
            onFusion: [],
            onRefine: [],
          },
          1,
        );
      }
    }
  }

  // Calculate new completion/perfection (including buff per-turn contributions)
  let newCompletion = safeAdd(
    state.completion,
    gains.completion + buffCompletion,
  );
  let newPerfection = safeAdd(
    state.perfection,
    gains.perfection + buffPerfection,
  );

  // Clamp to optional hard craft caps when available.
  if (
    config.maxCompletion !== undefined &&
    Number.isFinite(config.maxCompletion)
  ) {
    newCompletion = Math.min(newCompletion, config.maxCompletion);
  }
  if (
    config.maxPerfection !== undefined &&
    Number.isFinite(config.maxPerfection)
  ) {
    newPerfection = Math.min(newPerfection, config.maxPerfection);
  }

  // Update Completion Bonus stacks. 0.7.10: the buff now grants +10
  // Perfection Boost per stack (pre-0.7.10 it was +10% control per stack),
  // applied in the scaling base above via `perfectionBoost`.
  let newCompletionBonus = state.completionBonus;
  if (consumesTurn && targetCompletion > 0) {
    const bonusInfo = getBonusAndChance(newCompletion, targetCompletion);
    // Completion bonus stacks are guaranteed - 1 (first threshold doesn't count)
    newCompletionBonus = Math.max(0, bonusInfo.guaranteed - 1);
  }

  if (techniqueMaxStabilityDelta !== 0) {
    // A sealed max stability drops positive (restoring) deltas entirely.
    const effectiveTechniqueMaxStabilityDelta =
      maxStabilitySealed && techniqueMaxStabilityDelta > 0
        ? 0
        : techniqueMaxStabilityDelta;
    newStabilityPenalty = Math.min(
      state.initialMaxStability,
      Math.max(0, newStabilityPenalty - effectiveTechniqueMaxStabilityDelta),
    );
  }

  // Apply buff per-turn state changes
  newStability += buffStabilityDelta;
  newToxicity = Math.max(0, newToxicity + buffToxicityDelta);
  if (buffMaxStabilityDelta !== 0) {
    const effectiveBuffMaxStabilityDelta =
      maxStabilitySealed && buffMaxStabilityDelta > 0
        ? 0
        : buffMaxStabilityDelta;
    newStabilityPenalty = Math.min(
      state.initialMaxStability,
      Math.max(0, newStabilityPenalty - effectiveBuffMaxStabilityDelta),
    );
  }

  // Process harmony effects for sublime crafts (runs in processTurn after technique)
  let newHarmony = state.harmony;
  let conditionGenerationHarmony = state.harmony;
  let newHarmonyData = state.harmonyData;
  if (
    consumesTurn &&
    !isItemAction &&
    config.isSublimeCraft &&
    config.craftingType &&
    (state.harmonyData || config.craftingType === 'returningCycle')
  ) {
    // 0.7.6 scores Eccentric Decree from inside every completion/perfection
    // application, so replay this turn's applications in the runtime's order:
    // the technique's own effects first, then the per-turn buff effects the
    // reducer executes afterwards. Every other harmony ignores the list.
    let barChanges: readonly BarChangeEvent[] = [];
    if (recordBarChanges) {
      const techniqueBarContributions =
        gains.barContributions && gains.barContributions.length > 0
          ? scaleBarContributions(
              gains.barContributions,
              gains.completion,
              gains.perfection,
            )
          : synthesizeBarContributions(gains.completion, gains.perfection);
      barChanges = buildBarChangeEvents(
        phase.barStart.completion,
        phase.barStart.perfection,
        [
          ...phase.barContributions,
          ...techniqueBarContributions,
          ...buffBarContributions,
        ],
      );
    }
    const harmonyResult = processHarmonyEffect(
      state.harmonyData ?? { recommendedTechniqueTypes: [] },
      config.craftingType,
      skill.type,
      {
        poolCost: effectiveQiCost,
        startingMaxPool: config.maxQi,
        completion: newCompletion,
        perfection: newPerfection,
        maxCompletion: config.maxCompletion ?? newCompletion,
        maxPerfection: config.maxPerfection ?? newPerfection,
        targetCompletion: config.targetCompletion ?? 0,
        targetPerfection: config.targetPerfection ?? 0,
        barChanges,
      },
    );
    newHarmonyData = harmonyResult.harmonyData;
    conditionGenerationHarmony =
      harmonyResult.harmonyOverride ??
      state.harmony + harmonyResult.harmonyDelta;
    newHarmony = Math.max(
      -100,
      Math.min(
        100,
        harmonyResult.harmonyOverride ??
          state.harmony + harmonyResult.harmonyDelta,
      ),
    );

    // Apply direct state changes from harmony (e.g., Inscription penalty, Resonance stability loss)
    if (harmonyResult.stabilityDelta !== 0) {
      newStability += harmonyResult.stabilityDelta;
      stabilityProjection.change(harmonyResult.stabilityDelta);
    }
    if (harmonyResult.poolDelta !== 0) {
      newQi = clampQi(newQi + harmonyResult.poolDelta);
    }
    if (config.craftingType === 'returningCycle') {
      // G:540988-540991: direct drain bypasses spend triggers, then normal
      // cleanup floors and caps the pool. Precision arrives after buff ticking.
      newQi = clampQi(Math.floor(newQi));
      if (harmonyResult.precisionStacksAdded) {
        upsertBuffIntoMap(
          newBuffs,
          RETURNED_PRECISION,
          harmonyResult.precisionStacksAdded,
        );
      }
    }
    if (harmonyResult.stabilityPenaltyDelta !== 0) {
      const penalty = -interceptResource(
        'maxStability',
        -harmonyResult.stabilityPenaltyDelta,
        true,
      );
      stabilityProjection.change(0, penalty);
      newStabilityPenalty += penalty;
      newStabilityPenalty = Math.min(
        newStabilityPenalty,
        state.initialMaxStability,
      );
    }
  }

  const shouldDecay =
    !skill.preventsMaxStabilityDecay || hasSealedMaxStabilityBuff(newBuffs);
  if (orderedNumeric && consumesTurn && shouldDecay)
    stabilityProjection.change(0, -interceptResource('maxStability', -1, true));
  const cleanedStability = stabilityProjection.finish(
    state.initialMaxStability,
    !orderedNumeric && shouldDecay,
    consumesTurn,
  );
  newStability = cleanedStability.stability;
  newStabilityPenalty = cleanedStability.penalty;
  if (recordBarChanges && !consumesTurn) {
    phase.barContributions.push(
      ...(gains.barContributions?.length
        ? scaleBarContributions(
            gains.barContributions,
            gains.completion,
            gains.perfection,
          )
        : synthesizeBarContributions(gains.completion, gains.perfection)),
      ...buffBarContributions,
    );
  }
  const nextConsumedPillsThisTurn = consumesTurn
    ? 0
    : state.consumedPillsThisTurn + (isItemAction ? 1 : 0);
  const propagatedMaxPool = buffsCanChangeMaxPool(newBuffs)
    ? getEffectiveMaxPool(
        state.copy({
          qi: newQi,
          stability: newStability,
          stabilityPenalty: newStabilityPenalty,
          completion: newCompletion,
          perfection: newPerfection,
          toxicity: newToxicity,
          buffs: newBuffs,
          harmonyData: newHarmonyData,
          completionBonus: newCompletionBonus,
        }),
        config,
        newBuffs,
      )
    : Math.max(1, config.maxQi);
  // No pre-payment phase reads nativeVariables: only the initial availability
  // gate and the completed action's export use them. Refresh aliases once at
  // that boundary, including names removed by mastery effects, not per mastery.
  const propagatedNativeVariables = phase.masteryPhase
    ? state.nativeVariables
    : propagateNativeVariablesAfterAction(
        phase.nativeSource ?? state,
        {
          qi: newQi,
          maxPool: propagatedMaxPool,
          completion: newCompletion,
          perfection: newPerfection,
          stability: newStability,
          maxStability: state.initialMaxStability - newStabilityPenalty,
          stabilityPenalty: newStabilityPenalty,
          toxicity: newToxicity,
          consumedPillsThisTurn: nextConsumedPillsThisTurn,
          step: nextStep,
        },
        newBuffs,
        newHarmonyData,
        maxToxicity,
        config.pillsPerRound || 1,
      );

  const next = state.copy({
    qi: newQi,
    qiDroplets: state.qiDroplets,
    stability: newStability,
    stabilityPenalty: newStabilityPenalty,
    completion: newCompletion,
    perfection: newPerfection,
    controlBuffTurns: newControlBuffTurns,
    intensityBuffTurns: newIntensityBuffTurns,
    controlBuffMultiplier: newControlBuffMultiplier,
    intensityBuffMultiplier: newIntensityBuffMultiplier,
    toxicity: newToxicity,
    cooldowns: newCooldowns,
    items: newItems,
    consumedPillsThisTurn: nextConsumedPillsThisTurn,
    buffs: newBuffs,
    harmony: newHarmony,
    conditionGenerationHarmony,
    harmonyData: newHarmonyData,
    step: nextStep,
    completionBonus: newCompletionBonus,
    nativeVariables: propagatedNativeVariables,
    history: phase.masteryPhase
      ? phase.barStart.history
      : [...phase.barStart.history, skill.name],
  });
  appliedSurvivabilityFloors.set(next, cleanedStability.floor);
  appliedActionSuccessChances.set(next, actionSuccessChance);
  if (cleanedStability.survivalConditioned) {
    appliedSurvivalConditionedStability.set(
      next,
      cleanedStability.survivalConditioned,
    );
  }
  if (phase.masteryPhase)
    masteryStabilityProjections.set(next, stabilityProjection);
  return next;
}

/**
 * Get all skills that can be applied in the current state.
 * Now considers cooldowns, toxicity limits, and condition requirements.
 */
export function getAvailableSkills(
  state: CraftingState,
  config: OptimizerConfig,
  currentCondition?: CraftingCondition | string,
): SkillDefinition[] {
  const maxToxicity = config.maxToxicity || 0;
  const normalizedCondition =
    typeof currentCondition === 'string'
      ? normalizeCondition(currentCondition)
      : currentCondition;
  const conditionEffects = getConditionEffectsForConfig(
    config,
    normalizedCondition,
  );
  const openerKeys = config.playRules?.openerKeys;
  return config.skills.filter(
    (skill) =>
      !(
        openerKeys?.length &&
        openerKeys.includes(skill.key) &&
        isOpenerCovered(state, skill)
      ) &&
      canApplySkill(
        state,
        skill,
        config.minStability,
        maxToxicity,
        normalizedCondition,
        conditionEffects,
        config.pillsPerRound || 1,
        config,
      ),
  );
}

const grantedBuffs = new WeakMap<
  SkillDefinition,
  ReadonlyArray<{ key: string; label: string }>
>();

/** Every buff a skill can create, including through its mastery effects. */
export function getGrantedBuffs(
  skill: SkillDefinition,
): ReadonlyArray<{ key: string; label: string }> {
  const cached = grantedBuffs.get(skill);
  if (cached) return cached;
  const found = new Map<string, string>();
  const add = (buff: BuffDefinition | undefined): void => {
    const key = normalizeBuffName(buff?.name);
    if (key) found.set(key, buff!.name);
  };
  add(skill.grantedBuff);
  for (const effect of [
    ...(skill.effects ?? []),
    ...(skill.masteryEntries ?? []).flatMap((entry) =>
      Array.isArray(entry.effects) ? (entry.effects as TechniqueEffect[]) : [],
    ),
  ]) {
    if (effect?.kind === 'createBuff') add(effect.buff);
  }
  const result = Array.from(found, ([key, label]) => ({ key, label }));
  grantedBuffs.set(skill, result);
  return result;
}

/** An opener waits only while everything it would grant is still running. */
function isOpenerCovered(
  state: CraftingState,
  skill: SkillDefinition,
): boolean {
  const granted = getGrantedBuffs(skill);
  return (
    granted.length > 0 &&
    granted.every(({ key }) => state.getBuffStacks(key) > 0)
  );
}

/**
 * Check if the state is terminal (no valid actions possible).
 */
export function isTerminalState(
  state: CraftingState,
  config: OptimizerConfig,
  currentCondition?: CraftingCondition | string,
): boolean {
  return getAvailableSkills(state, config, currentCondition).length === 0;
}

/**
 * Get condition effects for the current condition and recipe type.
 * Prefers real game data (conditionEffectsData) over the hardcoded fallback table.
 */
export function getConditionEffectsForConfig(
  config: OptimizerConfig,
  condition: CraftingCondition | string | undefined,
): ConditionEffect[] {
  if (!condition) {
    return [];
  }
  const normalizedCondition = normalizeCondition(condition as string);
  if (!normalizedCondition) {
    return [];
  }
  // Prefer real game data when available
  if (config.conditionEffectsData) {
    return config.conditionEffectsData[normalizedCondition] || [];
  }
  // Fall back to hardcoded table
  if (!config.conditionEffectType) {
    return [];
  }
  return getConditionEffects(config.conditionEffectType, normalizedCondition);
}

/**
 * Diagnostic info for why a skill is blocked.
 */
export interface SkillBlockedReason {
  skillName: string;
  /** Game-facing label; optional for older saved results. */
  displayName?: string;
  reason: 'cooldown' | 'qi' | 'stability' | 'toxicity' | 'condition';
  details: string;
}

/**
 * Get diagnostic information about why each skill is blocked.
 * Returns an array of reasons for all skills that cannot be used.
 */
export function getBlockedSkillReasons(
  state: CraftingState,
  config: OptimizerConfig,
  currentCondition?: string,
): SkillBlockedReason[] {
  const reasons: SkillBlockedReason[] = [];
  const maxToxicity = config.maxToxicity || 0;
  const normalizedCondition = currentCondition
    ? normalizeCondition(currentCondition)
    : undefined;
  const conditionEffects = getConditionEffectsForConfig(
    config,
    normalizedCondition,
  );

  for (const skill of config.skills) {
    const isItemAction = skill.actionKind === 'item';

    if (state.stability <= 0) {
      reasons.push({
        skillName: skill.name,
        displayName: skill.displayName,
        reason: 'stability',
        details: 'Requires stability above 0',
      });
      continue;
    }

    if (state.qiDroplets < (skill.dropletCost ?? 0)) {
      reasons.push({
        skillName: skill.name,
        displayName: skill.displayName,
        reason: 'qi',
        details: `Need ${skill.dropletCost} Qi Droplets (have ${state.qiDroplets})`,
      });
      continue;
    }

    if (!isItemAction) {
      if (skill.firstActionOnly && state.step !== 0) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'condition',
          details: 'Can only be used as the first action',
        });
        continue;
      }
      if (
        skill.minStability !== undefined &&
        state.stability <= skill.minStability
      ) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'stability',
          details: `Requires stability above ${skill.minStability} (have ${state.stability})`,
        });
        continue;
      }
      if (isSkillBlockedAtMaxStacks(state, skill)) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'condition',
          details: 'Granted buff is already at maximum stacks',
        });
        continue;
      }
      if (skill.buffRequirement) {
        const have = state.getBuffStacks(skill.buffRequirement.buffName);
        if (have < skill.buffRequirement.amount) {
          reasons.push({
            skillName: skill.name,
            displayName: skill.displayName,
            reason: 'condition',
            details: `Requires ${skill.buffRequirement.amount} ${skill.buffRequirement.buffName} (have ${have})`,
          });
          continue;
        }
      }
      if (skill.buffCost) {
        const have = state.getBuffStacks(skill.buffCost.buffName);
        const required = skill.buffCost.consumeAll
          ? 1
          : (skill.buffCost.amount ?? 0);
        if (required > 0 && have < required) {
          reasons.push({
            skillName: skill.name,
            displayName: skill.displayName,
            reason: 'condition',
            details: `Requires ${required} ${skill.buffCost.buffName} (have ${have})`,
          });
          continue;
        }
      }
    }

    // Check cooldown
    if (!isItemAction && state.isOnCooldown(skill.key)) {
      const turnsLeft = state.cooldowns.get(skill.key) || 0;
      reasons.push({
        skillName: skill.name,
        displayName: skill.displayName,
        reason: 'cooldown',
        details: `On cooldown (${turnsLeft} turn${turnsLeft > 1 ? 's' : ''} left)`,
      });
      continue;
    }

    // Check condition requirement
    if (!isItemAction && skill.conditionRequirement && currentCondition) {
      const conditionMet = checkConditionRequirement(
        skill.conditionRequirement,
        currentCondition,
      );
      if (!conditionMet) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'condition',
          details: `Requires ${skill.conditionRequirement} condition (current: ${currentCondition})`,
        });
        continue;
      }
    }

    if (isItemAction) {
      const itemKey = normalizeBuffName(skill.itemName || skill.key);
      const available = state.items.get(itemKey) ?? 0;
      if (available <= 0) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'qi',
          details: 'No remaining item uses',
        });
        continue;
      }

      const perTurnLimit = Math.max(1, Math.floor(config.pillsPerRound || 1));
      if (state.consumedPillsThisTurn >= perTurnLimit) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'condition',
          details: `Item usage limit reached (${state.consumedPillsThisTurn}/${perTurnLimit})`,
        });
        continue;
      }

      if (skill.reagentOnlyAtStepZero && state.step !== 0) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'condition',
          details: 'Reagents can only be used on step 0',
        });
        continue;
      }
    }

    const effectiveCosts = calculateEffectiveActionCosts(
      state,
      skill,
      config.minStability,
      conditionEffects,
      config,
    );

    // Check qi requirement
    if (state.qi < effectiveCosts.qiCost) {
      reasons.push({
        skillName: skill.name,
        displayName: skill.displayName,
        reason: 'qi',
        details: `Need ${effectiveCosts.qiCost} Qi (have ${state.qi})`,
      });
      continue;
    }

    // Check toxicity requirement
    if (maxToxicity > 0 && skill.toxicityCost) {
      if (state.toxicity + skill.toxicityCost > maxToxicity) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'toxicity',
          details: `Would exceed max toxicity (${state.toxicity} + ${skill.toxicityCost} > ${maxToxicity})`,
        });
        continue;
      }
    }

    if (!isItemAction) {
      const nativeCanUse = runNativeCanUseActionPrecheck({
        state,
        skill,
        currentCondition,
        conditionEffects,
        maxToxicity,
        minStability: config.minStability,
        pillsPerRound: config.pillsPerRound || 1,
        effectiveQiCost: effectiveCosts.qiCost,
      });
      if (nativeCanUse === false) {
        reasons.push({
          skillName: skill.name,
          displayName: skill.displayName,
          reason: 'condition',
          details: 'Blocked by game-native canUseAction precheck',
        });
        continue;
      }
    }
  }

  return reasons;
}
