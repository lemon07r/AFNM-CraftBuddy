/**
 * CraftBuddy - Game-Accurate Type Definitions
 *
 * These types match the authoritative game code from CraftingStuff.
 * Used to ensure the optimizer accurately models game mechanics.
 */

/**
 * Crafting condition types matching the game.
 */
export type CraftingCondition =
  | 'neutral'
  | 'positive'
  | 'negative'
  | 'veryPositive'
  | 'veryNegative';

/**
 * Technique action types.
 */
export type TechniqueType = 'fusion' | 'refine' | 'stabilize' | 'support';

/**
 * Recipe condition effect types - each affects different stats.
 */
export type RecipeConditionEffectType =
  | 'perfectable' // Control
  | 'fuseable' // Intensity
  | 'flowing' // Both Control and Intensity
  | 'energised' // Pool Cost
  | 'stable' // Stability Cost
  | 'fortuitous'; // Success Chance

/**
 * Harmony types for sublime crafts.
 */
export type HarmonyType =
  | 'forge'
  | 'alchemical'
  | 'inscription'
  | 'resonance'
  | 'formless'
  | 'enhancingEcho'
  | 'eccentricDecree'
  | 'captivatingCadence'
  | 'returningCycle';

/**
 * Scaling definition matching game's Scaling type.
 * Used for calculating effect amounts with various modifiers.
 */
export interface Scaling {
  /** Base value */
  value: number;
  /** Stat to multiply by (control, intensity, stacks, etc.) */
  stat?: string;
  /** Additional scaling variable name */
  scaling?: string;
  /** Custom equation string */
  eqn?: string;
  /** Custom scaling with multiplier */
  customScaling?: { multiplier: number; scaling: string; upgradeKey?: string };
  /** Additive equation */
  additiveEqn?: string;
  multiplier?: Scaling;
  scalingMax?: Scaling;
  roundToInteger?: boolean;
  scalesWithRoomEffectiveness?: boolean;
  scalesWithCharisma?: boolean;
  charismaScalingPivot?: number;
  isItem?: boolean;
  multiplyByStanceLength?: boolean;
  /** Maximum value cap */
  max?: Scaling;
  /** Game flag for multi-stance contexts (crafting uses 1). */
  divideByStanceLength?: boolean;
  /** Mastery upgrade hook key on scaling nodes. */
  upgradeKey?: string;
  /** Optional incremental scaling field in game data. */
  increment?: number;
  /** Optional buff payload passthrough from game data. */
  buff?: unknown;
}

/**
 * Technique/buff effect condition types used by the game.
 */
export type CraftingTechniqueCondition =
  | {
      kind: 'buff';
      buff: { name: string } | 'self';
      count: number;
      mode: 'more' | 'less' | 'equal';
    }
  | {
      kind: 'perfection' | 'stability' | 'completion' | 'pool' | 'toxicity';
      percentage: number;
      mode: 'more' | 'less';
    }
  | {
      kind: 'condition';
      condition: string;
      count?: number;
    }
  | {
      kind: 'chance';
      percentage: number;
    };

/**
 * Result for deterministic condition evaluation.
 * `probability` is 0..1 and defaults to 1 for hard conditions.
 */
export interface ConditionEvaluation {
  met: boolean;
  probability: number;
}

/**
 * Buff effect kinds matching the game.
 */
export type BuffEffectKind =
  | 'completion'
  | 'perfection'
  | 'stability'
  | 'maxStability'
  | 'pool'
  | 'negate'
  | 'createBuff'
  | 'addStack'
  | 'changeToxicity'
  | 'modifyBuffGroup'
  | 'setState';

/**
 * Buff effect definition.
 */
export interface BuffEffect {
  kind: BuffEffectKind;
  amount?: Scaling;
  /** `false` keeps a completion gain derived from another gain from critting. */
  canCrit?: boolean;
  stacks?: Scaling;
  buff?: BuffDefinition;
  condition?: CraftingTechniqueCondition;
  /**
   * `setState` (0.7.7+): which key of the holding buff's `internalState` to
   * write, the Scaling to evaluate, and whether to overwrite ('set', the
   * default) or accumulate ('add').
   */
  key?: string;
  keys?: string[];
  value?: Scaling;
  group?: string;
  mode?: 'set' | 'add' | 'all' | 'highest' | 'lowest' | 'random';
}

/**
 * Crafting events a buff can react to through `triggeredEffects` (0.7.7+).
 * The firing event puts `amount` (size of the change, always positive) into
 * the block's eqn scope; the two bar triggers add `percentGained`, that one
 * change's share of the recipe with threshold inflation priced in.
 */
export type CraftingBuffTrigger =
  | 'poolSpent'
  | 'poolRestored'
  | 'stabilitySpent'
  | 'stabilityRestored'
  | 'completionGained'
  | 'perfectionGained'
  | 'actionResolved'
  | 'actionFailed'
  | 'crit'
  | `stackGained.${string}`
  | `stackLost.${string}`;

export interface CraftingTriggeredEffectBlock {
  trigger: CraftingBuffTrigger | string;
  effects: BuffEffect[];
}

/**
 * Buff stat modifiers.
 */
export interface BuffStats {
  control?: Scaling;
  intensity?: Scaling;
  critchance?: Scaling;
  critmultiplier?: Scaling;
  overcrit?: Scaling;
  overcritCapBonus?: Scaling;
  refinementCritChance?: Scaling;
  poolCostFlat?: Scaling;
  poolCostPercentage?: Scaling;
  stabilityCostPercentage?: Scaling;
  successChanceBonus?: Scaling;
  [key: string]: Scaling | undefined;
}

/**
 * Complete buff definition matching game structure.
 */
export interface CraftingEffectInterceptor {
  scope?: 'technique' | 'resource';
  techniqueTypes?: TechniqueType[];
  trigger?: CraftingTechniqueCondition;
  modifier: { kind: 'multiply'; value: number | Scaling };
  appliesTo: Array<
    | 'completion'
    | 'perfection'
    | 'stability'
    | 'maxStability'
    | 'pool'
    | 'cleanseToxicity'
  >;
  effects?: BuffEffect[];
}

export interface BuffDefinition {
  overcritChainGrowth?: number;
  critCycle?: { interval: number; critchance: number; overcrit: number };
  craftingEffectInterceptors?: CraftingEffectInterceptor[];
  /** @deprecated Compatibility with pre-0.7.20 replay snapshots only. */
  stabilityLossPrevention?: { uses: number };
  additionalVariables?: Record<string, number>;
  name: string;
  buffType?: string;
  icon?: string;
  canStack: boolean;
  maxStacks?: number;
  /** Stat modifiers provided by this buff */
  stats?: BuffStats;
  /** Effects executed every turn */
  effects: BuffEffect[];
  /** Effects executed on fusion actions */
  onFusion?: BuffEffect[];
  /** Effects executed on refine actions */
  onRefine?: BuffEffect[];
  /** Effects executed on stabilize actions */
  onStabilize?: BuffEffect[];
  /** Effects executed on support actions */
  onSupport?: BuffEffect[];
  /**
   * Effect blocks run the moment a matching crafting event fires (0.7.7+),
   * rather than once per action alongside `effects`.
   */
  triggeredEffects?: CraftingTriggeredEffectBlock[];
  /**
   * Expressions evaluated when this buff is created, seeding the instance's
   * `internalState` (0.7.7+).
   */
  initialState?: Record<string, string>;
  /**
   * Seals the craft's maximum stability while held (0.7.7+): the ceiling falls
   * by one every action regardless of the technique's `noMaxStabilityLoss`,
   * and maxStability-restoring effects are dropped.
   */
  sealedMaxStability?: boolean;
  /**
   * Lifts the achievable perfection/completion cap by this many threshold
   * steps while held (0.7.9+, e.g. the reworked Purifying Flame). The game
   * computes it once per craft and threads it into `getMaxCompletion` /
   * `getMaxPerfection` as `maxStepsBoost`; modContent sums it from live buffs
   * and passes it through, so the optimizer sees the raised cap directly and
   * never reads this field itself.
   */
  bonusMaximumQuality?: Scaling;
  /**
   * Awards bonus quality stars on the finished item when the craft reaches the
   * maximum possible tier (0.7.9+). Quality stars are a finished-item property,
   * not an in-progress bar, so the optimizer does not simulate this; kept for
   * type parity with the runtime buff payload.
   */
  bonusQuality?: Scaling;
  /**
   * Rewrites upcoming-condition queue rolls while held (0.7.7+): each slot
   * comes up non-Balanced with this chance (0-1) instead of following the
   * usual drift. The highest value across held buffs wins.
   */
  discordantConditions?: number;
  displayLocation?: 'player' | 'recipe';
}

/**
 * Active buff instance with stacks.
 */
export interface ActiveBuff {
  definition: BuffDefinition;
  stacks: number;
}

/**
 * Technique effect kinds matching the game.
 */
export type TechniqueEffectKind =
  | 'completion'
  | 'perfection'
  | 'stability'
  | 'maxStability'
  | 'pool'
  | 'createBuff'
  | 'consumeBuff'
  | 'modifyBuffGroup'
  | 'cleanseToxicity';

/**
 * Technique effect definition.
 */
export interface TechniqueEffect {
  kind: TechniqueEffectKind;
  amount?: Scaling;
  /** `false` keeps a completion gain derived from another gain from critting. */
  canCrit?: boolean;
  stacks?: Scaling;
  buff?: BuffDefinition;
  condition?: CraftingTechniqueCondition;
  group?: string;
  mode?: 'all' | 'highest' | 'lowest' | 'random';
}

/**
 * Mastery definition matching the game.
 */
export type TechniqueMastery =
  | { kind: 'control'; percentage: number }
  | { kind: 'intensity'; percentage: number }
  | { kind: 'critchance'; percentage: number }
  | { kind: 'critmultiplier'; percentage: number }
  | { kind: 'effect'; effects: TechniqueEffect[] }
  | { kind: 'poolcost'; change: number }
  | { kind: 'stabilitycost'; change: number }
  | { kind: 'successchance'; change: number }
  | {
      kind: 'upgrade';
      upgradeKey: string;
      change: number;
      shouldMultiply?: boolean;
    };

/**
 * Complete technique definition matching game structure.
 */
export interface TechniqueDefinition {
  name: string;
  key: string;
  icon?: string;
  poolCost: number;
  toxicityCost?: number;
  dropletCost?: number;
  noQiCost?: boolean;
  stabilityCost: number;
  noMaxStabilityLoss?: boolean;
  successChance: number; // 0-1
  cooldown: number;
  currentCooldown: number;
  buffCost?: { buff: BuffDefinition; amount: number };
  buffRequirement?: { buff: BuffDefinition; amount: number };
  conditionRequirement?: CraftingCondition;
  effects: TechniqueEffect[];
  type: TechniqueType;
  mastery?: TechniqueMastery[];
}

/**
 * Condition effect for a specific condition type.
 */
export interface ConditionEffect {
  kind: 'control' | 'intensity' | 'pool' | 'stability' | 'chance';
  multiplier?: number; // For control/intensity/pool/stability
  bonus?: number; // For chance (flat bonus)
}

/**
 * Recipe condition effects structure.
 */
export interface RecipeConditionEffects {
  conditionEffects: {
    [key in CraftingCondition]: {
      effects: ConditionEffect[];
    };
  };
}

/**
 * Forge Works sub-system data.
 */
export interface ForgeWorksData {
  heat: number;
  /**
   * Heat value whose buff is currently applied.
   *
   * The runtime only refreshes the Heat buff for heat 0, 2-3, 4-6, 7-9 and 10;
   * at heat 1 it skips the update entirely, so the previous band's buff stays
   * active. Tracking the last buffed heat reproduces that hole exactly.
   */
  lastBuffedHeat?: number;
}

/**
 * Alchemical Arts sub-system data.
 */
export interface AlchemicalArtsData {
  charges: TechniqueType[];
  lastCombo: TechniqueType[];
}

/**
 * Inscribed Patterns sub-system data.
 */
export interface InscribedPatternsData {
  currentBlock: TechniqueType[];
  completedBlocks: number;
  stacks: number;
}

/**
 * Spiritual Resonance sub-system data.
 */
export interface ResonanceData {
  resonance: TechniqueType | undefined;
  strength: number;
  pendingResonance?: TechniqueType;
  pendingCount: number;
}

/**
 * Enhancing Echo sub-system data.
 *
 * Actions are worked in pairs: the first action of a pair attunes to its type,
 * and repeating that type echoes it (+10 harmony, half costs). Any other type
 * is a discord (-10 harmony, doubled costs) and the pair fails.
 */
export interface EnhancingEchoData {
  /** The type of the first action of the current pair, awaiting its echo. */
  attunedType: TechniqueType | undefined;
  /** Outcome of the most recent action, for display and diagnostics. */
  lastOutcome?: 'attune' | 'echo' | 'discord';
}

/**
 * Eccentric Decree sub-system data.
 *
 * The decree demands progress on one bar at a time. Raising the focused bar
 * grants harmony; raising the other bar costs harmony and qi. The focus flips
 * whenever the focused bar clears a band.
 */
export interface EccentricDecreeData {
  /** The bar the decree currently demands progress on. */
  focusedBar: 'completion' | 'perfection';
  /** Clamped completion at the end of the previous action, for delta detection. */
  lastCompletion: number;
  /** Clamped perfection at the end of the previous action, for delta detection. */
  lastPerfection: number;
  /** Bar values when the current action started; focus flips against these. */
  actionStartCompletion?: number;
  actionStartPerfection?: number;
}

/**
 * Captivating Cadence sub-system data (0.7.11+).
 *
 * Changing action types builds a cadence chain: the first action starts the
 * chain, subsequent non-repeating actions award 3 * chain harmony and +2%
 * control and intensity per chain point. Repeating the previous action type
 * breaks the chain, losing 50 harmony and 1 max stability.
 */
export interface CaptivatingCadenceData {
  /** Type of the previous action. */
  lastAction?: TechniqueType;
  /** Current consecutive non-repeating chain count. */
  chain: number;
  /** UI animation counter. */
  pulseKey?: number;
  /** Last action outcome for diagnostics. */
  lastOutcome?: 'build' | 'break';
}

/**
 * Harmony type data for sublime crafts.
 * Matches game's HarmonyData structure with sub-system specific data.
 *
 * Formless Way has no sub-system state: it simply pins harmony at 33.
 */
export interface ReturningCycleData {
  charges: number;
  storedQi: number;
  chargeSize: number;
  pulseKey?: number;
  lastOutcome?: 'charge' | 'drain' | 'release';
}

export interface HarmonyData {
  forgeWorks?: ForgeWorksData;
  alchemicalArts?: AlchemicalArtsData;
  inscribedPatterns?: InscribedPatternsData;
  resonance?: ResonanceData;
  enhancingEcho?: EnhancingEchoData;
  eccentricDecree?: EccentricDecreeData;
  captivatingCadence?: CaptivatingCadenceData;
  returningCycle?: ReturningCycleData;
  recommendedTechniqueTypes: TechniqueType[];
  /**
   * Optional extensible payload used by some harmony systems.
   * The base game exposes this as `additionalData?: any`.
   */
  additionalData?: Record<string, unknown>;
}

/**
 * Variables object passed to scaling calculations.
 */
export interface ScalingVariables {
  control: number;
  intensity: number;
  critchance: number;
  critmultiplier: number;
  overcrit: number;
  overcritCapBonus: number;
  refinementCritChance: number;
  pool: number;
  maxpool: number;
  toxicity: number;
  maxtoxicity: number;
  resistance: number;
  itemEffectiveness: number;
  pillsPerRound: number;
  poolCostFlat: number;
  successChanceBonus: number;
  stacks: number;
  /**
   * 0.7.10 crafting boost stats (percent). Applied, in order, after the crit
   * multiplier to positive applications of the matching bar: the runtime
   * floors `gain * (1 + boost / 100)` per applied gain (applyCompletion /
   * applyPerfection / applyStability / applyPool), never on negative amounts.
   * Only `perfectionBoost` has a data source in 0.7.10: the Completion Bonus
   * buff grants +10 per stack, replacing the pre-0.7.10 control buff.
   */
  completionBoost: number;
  perfectionBoost: number;
  stabilityBoost: number;
  qiBoost: number;
  [key: string]: number;
}

// Compatibility exports; outcome owns all band arithmetic.
export {
  BAND_GROWTH_RATIO as EXPONENTIAL_SCALING_FACTOR,
  getBonusAndChance,
} from './outcome';

const critExpectationCache = new Map<string, number>();
const MAX_CRIT_EXPECTATION_CACHE_SIZE = 128;

/**
 * How crit stats past their cap turn into Crit Multiplier points, per point of
 * excess. The integration layer reads the live values from the game's public
 * crit helper; these AFNM 0.7.27 values apply when it cannot.
 */
export interface CritConversion {
  /** Crit Multiplier % per 1% Crit Chance above 100%. */
  perExcessChance: number;
  /** Crit Multiplier % per 1% Overcrit above 90%. */
  perExcessOvercrit: number;
}

export const DEFAULT_CRIT_CONVERSION: Readonly<CritConversion> = Object.freeze({
  perExcessChance: 1.5,
  perExcessOvercrit: 2.5,
});

let critConversion: Readonly<CritConversion> = DEFAULT_CRIT_CONVERSION;

/** Install the conversion for following searches in this thread. */
export function setCritConversion(
  conversion: Readonly<CritConversion> = DEFAULT_CRIT_CONVERSION,
): void {
  if (
    conversion.perExcessChance === critConversion.perExcessChance &&
    conversion.perExcessOvercrit === critConversion.perExcessOvercrit
  )
    return;
  critConversion = { ...conversion };
  critExpectationCache.clear();
}

/**
 * Exact expectation of the 0.7.20 crit roll, without calling its random native
 * helper. Each chain contribution is weighted by the probability of reaching
 * it (all preceding chain rolls must succeed).
 */
export function calculateExpectedCritMultiplier(
  critChance: number,
  critMultiplier: number,
  overcrit = 0,
  overcritCapBonus = 0,
  chainGrowth = 0,
): number {
  // Most search frames have no overcrit. Keep the original arithmetic and avoid
  // both chain work and memo-key allocation on that path.
  if (overcrit === 0) {
    const chance = Math.max(0, Math.min(critChance, 100)) / 100;
    const multiplier =
      (critMultiplier +
        Math.max(0, critChance - 100) * critConversion.perExcessChance) /
      100;
    return 1 - chance + chance * multiplier;
  }
  const cacheKey = `${critChance},${critMultiplier},${overcrit},${overcritCapBonus},${chainGrowth}`;
  const cached = critExpectationCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const excessCritChance = Math.max(0, critChance - 100);
  const bonusCritMultiplier = excessCritChance * critConversion.perExcessChance;
  const effectiveCritMultiplier =
    critMultiplier +
    bonusCritMultiplier +
    Math.max(0, overcrit - 90) * critConversion.perExcessOvercrit;

  // For deterministic simulation, use expected value
  const actualCritChance = Math.max(0, Math.min(critChance, 100)) / 100;
  const critMultiplierAsRatio = effectiveCritMultiplier / 100;

  let expectedChain = 1;
  if (overcrit > 0) {
    const cap = Math.min(
      overcrit,
      Math.min(99, 90 + Math.max(0, overcritCapBonus)),
    );
    let threshold = Math.max(0, Math.min(critChance, 100));
    let reachProbability = 1;
    for (let step = 0; step < 9; step++) {
      threshold = Math.floor((threshold * cap) / 100);
      if (threshold <= 0) break;
      reachProbability *= Math.min(threshold, 100) / 100;
      expectedChain += reachProbability * (1 + chainGrowth / 100) ** step;
    }
  }
  const expectation =
    1 -
    actualCritChance +
    actualCritChance * critMultiplierAsRatio * expectedChain;
  if (critExpectationCache.size >= MAX_CRIT_EXPECTATION_CACHE_SIZE)
    critExpectationCache.clear();
  critExpectationCache.set(cacheKey, expectation);
  return expectation;
}

/**
 * Expression compiler for trusted game-authored formulas.
 * Uses `new Function` with constrained input checks and guarded scope access.
 */
const EXPRESSION_CACHE = new Map<
  string,
  (variables: ScalingVariables) => number
>();
const MAX_EXPRESSION_CACHE_SIZE = 256;
const MAX_EXPRESSION_LENGTH = 1024;
const ALLOWED_EXPRESSION_CHARS = /^[\w\s+\-*/%^().,<>=!&|:{}?]+$/;
const BLOCKED_EXPRESSION_KEYWORDS =
  /\b(?:while|for|do|switch|try|catch|finally|class|function|new|return|throw|import|export|await|yield|with|const|let|var|delete|this|super)\b/i;
const UNARY_MINUS_BEFORE_POWER_RE =
  /(^|[(,+\-/%<>=!&|?:]|(?<!\*)\*)(\s*)-(?=\s*[\w.]+\s*\*\*)/g;
const ASSIGNMENT_OPERATOR_RE = /(^|[^=!<>])=($|[^=])/;
const JS_RESERVED_WORDS = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'if',
  'else',
  'return',
  'const',
  'let',
  'var',
  'new',
  'this',
  'typeof',
  'instanceof',
  'in',
  'void',
  'delete',
  'function',
  'while',
  'for',
  'do',
  'switch',
  'case',
  'break',
  'continue',
  'default',
  'try',
  'catch',
  'finally',
  'throw',
  'class',
  'extends',
  'super',
  'import',
  'export',
  'await',
  'yield',
  'with',
  'Math',
]);

function normalizeVariableKey(key: string): string {
  return key.trim().toLowerCase().replace(/\s+/g, '_');
}

function cacheCompiledExpression(
  eqn: string,
  compiled: (variables: ScalingVariables) => number,
): void {
  if (
    !EXPRESSION_CACHE.has(eqn) &&
    EXPRESSION_CACHE.size >= MAX_EXPRESSION_CACHE_SIZE
  ) {
    const oldestKey = EXPRESSION_CACHE.keys().next().value as
      | string
      | undefined;
    if (oldestKey !== undefined) {
      EXPRESSION_CACHE.delete(oldestKey);
    }
  }
  EXPRESSION_CACHE.set(eqn, compiled);
}

function getVariableValue(
  variables: ScalingVariables,
  key: string,
  defaultValue: number = 0,
): number {
  if (!key) return defaultValue;
  if (key in variables) {
    return variables[key];
  }
  const lower = key.toLowerCase();
  if (lower in variables) {
    return variables[lower];
  }
  const normalized = normalizeVariableKey(key);
  if (normalized in variables) {
    return variables[normalized];
  }
  return defaultValue;
}

function compileExpression(
  eqn: string,
): ((variables: ScalingVariables) => number) | null {
  if (EXPRESSION_CACHE.has(eqn)) {
    return EXPRESSION_CACHE.get(eqn)!;
  }

  if (!eqn || eqn.length > MAX_EXPRESSION_LENGTH) {
    return null;
  }

  if (!ALLOWED_EXPRESSION_CHARS.test(eqn)) {
    return null;
  }

  let normalized = eqn
    .replace(/\band\b/g, '&&')
    .replace(/\bor\b/g, '||')
    .replace(/\bnot\b/g, '!')
    .replace(/\^/g, '**')
    .replace(/\{rng\}/g, '0.5')
    // mathjs reads unary minus below `^` (-2^2 = -4); JS rejects `-2**2`.
    // `(-1)*` keeps the mathjs result because `**` binds tighter than `*`.
    .replace(UNARY_MINUS_BEFORE_POWER_RE, '$1$2(-1)*');

  if (BLOCKED_EXPRESSION_KEYWORDS.test(normalized)) {
    return null;
  }

  if (ASSIGNMENT_OPERATOR_RE.test(normalized)) {
    return null;
  }

  const symbolMatches = normalized.match(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g) || [];
  const referencedSymbols = new Set(
    symbolMatches.filter(
      (symbol) =>
        !JS_RESERVED_WORDS.has(symbol) &&
        symbol !== 'floor' &&
        symbol !== 'ceil' &&
        symbol !== 'round' &&
        symbol !== 'min' &&
        symbol !== 'max' &&
        symbol !== 'abs' &&
        symbol !== 'sqrt' &&
        symbol !== 'sign',
    ),
  );

  try {
    if (!/\.[a-zA-Z_]/.test(normalized)) {
      const decls = Array.from(referencedSymbols)
        .map((sym) => `const ${sym} = __vars[${JSON.stringify(sym)}] ?? 0;`)
        .join(' ');
      const fastFn = new Function(
        '__vars',
        'floor',
        'ceil',
        'round',
        'min',
        'max',
        'abs',
        'sqrt',
        'sign',
        `"use strict"; ${decls} return (${normalized});`,
      ) as (
        __vars: ScalingVariables,
        floor: typeof Math.floor,
        ceil: typeof Math.ceil,
        round: typeof Math.round,
        min: typeof Math.min,
        max: typeof Math.max,
        abs: typeof Math.abs,
        sqrt: typeof Math.sqrt,
        sign: typeof Math.sign,
      ) => unknown;

      const wrapped = (variables: ScalingVariables): number => {
        const result = fastFn(
          variables,
          Math.floor,
          Math.ceil,
          Math.round,
          Math.min,
          Math.max,
          Math.abs,
          Math.sqrt,
          Math.sign,
        );
        if (typeof result === 'boolean') {
          return result ? 1 : 0;
        }
        return typeof result === 'number' && Number.isFinite(result)
          ? result
          : 0;
      };
      cacheCompiledExpression(eqn, wrapped);
      return wrapped;
    }

    const fn = new Function(
      'scope',
      `with (scope) { return (${normalized}); }`,
    ) as (
      scope: Record<string, number | ((...args: number[]) => number)>,
    ) => unknown;

    const wrapped = (variables: ScalingVariables): number => {
      const scope: Record<string, number | ((...args: number[]) => number)> = {
        floor: Math.floor,
        ceil: Math.ceil,
        round: Math.round,
        min: Math.min,
        max: Math.max,
        abs: Math.abs,
        sqrt: Math.sqrt,
        sign: Math.sign,
        ...variables,
      };
      const proxy = new Proxy(scope, {
        has: () => true,
        get: (
          target,
          prop: string | symbol,
        ): number | ((...args: number[]) => number) => {
          if (typeof prop !== 'string') return 0;
          if (prop in target) {
            return target[prop]!;
          }
          if (referencedSymbols.has(prop)) {
            return 0;
          }
          return 0;
        },
      });
      const result = fn(proxy);
      // Game-authored condition expressions such as `stacks >= 9` evaluate to a
      // boolean. The runtime tests them with `evaluateExpression(cond, vars) > 0`,
      // where JS coerces `true` to 1, so booleans must survive as 1/0 here.
      if (typeof result === 'boolean') {
        return result ? 1 : 0;
      }
      return typeof result === 'number' && Number.isFinite(result) ? result : 0;
    };
    cacheCompiledExpression(eqn, wrapped);
    return wrapped;
  } catch {
    return null;
  }
}

/**
 * Expression evaluator for game equations with variable substitution.
 * Returns 0 for invalid or blocked expressions.
 */
export function evalExpression(
  eqn: string,
  variables: ScalingVariables,
): number {
  if (!eqn) return 0;
  const compiled = compileExpression(eqn);
  if (!compiled) {
    console.warn(`[CraftBuddy] Failed to compile expression: ${eqn}`);
    return 0;
  }

  return compiled(variables);
}

/**
 * Evaluate a Scaling object to get the final value.
 * Matches game's evaluateScaling function.
 */
export function evaluateScaling(
  scaling: Scaling | undefined,
  variables: ScalingVariables,
  defaultValue: number = 0,
  preMaxTransform?: (value: number) => number,
  skipRounding = false,
): number {
  if (!scaling) return defaultValue;

  // Keep scaling evaluation fully local inside optimizer simulation.
  // Live native evaluateScaling has proven not to be referentially transparent
  // for hypothetical future states: it can reflect ambient runtime state and
  // already-upgraded payloads instead of only the variables we pass in. That
  // makes search-path gains drift from the simulated state graph.

  let result = scaling.value;

  // Multiply by stat value if specified (runtime evaluateScaling defaults missing stat to 1)
  if (scaling.stat) {
    result *= getVariableValue(variables, scaling.stat, 1);
  }

  // Multiply by scaling variable if specified
  if (scaling.scaling) {
    let value = getVariableValue(variables, scaling.scaling);
    if (scaling.scalingMax) {
      const cap = evaluateScaling(scaling.scalingMax, variables);
      value = cap < 0 ? Math.max(value, cap) : Math.min(value, cap);
    }
    result *= value;
  }

  // Apply custom equation
  if (scaling.eqn) {
    result *= evalExpression(scaling.eqn, variables);
  }

  if (scaling.isItem) result *= 1 + (variables.itemEffectiveness ?? 0) / 100;
  if (scaling.scalesWithCharisma) {
    const pivot = scaling.charismaScalingPivot ?? 0;
    result = pivot + (result - pivot) * (variables.charismaMultiplier ?? 1);
  }

  // Apply custom scaling with multiplier
  if (scaling.customScaling) {
    const scaleValue = getVariableValue(
      variables,
      scaling.customScaling.scaling,
    );
    result *= 1 + scaling.customScaling.multiplier * scaleValue;
  }

  // Add additive equation result
  if (scaling.additiveEqn) {
    result += evalExpression(scaling.additiveEqn, variables);
  }
  if (scaling.scalesWithRoomEffectiveness) {
    result *= 1 + (variables.roomEffectiveness ?? 0) / 100;
  }

  if (skipRounding) {
    // Interceptor multipliers retain their fractional precision.
  } else if (result > 10) {
    result = Math.floor(result);
  } else if (result < -10) {
    result = Math.ceil(result);
  } else if (Number.isInteger(result)) {
    if (result === 0) result = 0;
  } else {
    result = parseFloat(result.toFixed(Math.abs(result) < 0.01 ? 4 : 2));
    if (result % 1 === 0) {
      result = Math.floor(result);
    }
  }

  if (preMaxTransform) result = preMaxTransform(result);
  if (scaling.multiplier) {
    result *= evaluateScalingMultiplier(scaling.multiplier, variables);
  }

  // Apply max cap
  if (scaling.max) {
    const maxValue = evaluateScaling(scaling.max, variables, Infinity);
    result =
      maxValue < 0 ? Math.max(result, maxValue) : Math.min(result, maxValue);
  }

  if (scaling.divideByStanceLength) {
    result = Math.floor(result);
  }
  if (scaling.multiplyByStanceLength) result = Math.floor(result);
  if (scaling.roundToInteger) result = Math.round(result);

  return result;
}

function evaluateScalingMultiplier(
  scaling: Scaling,
  vars: ScalingVariables,
): number {
  if (
    scaling.value > 0 &&
    scaling.value < 1 &&
    scaling.stat === undefined &&
    scaling.scaling !== undefined
  ) {
    const step = Math.floor(1 / scaling.value);
    const count = vars[scaling.scaling] ?? 0;
    let result: number;
    if (scaling.increment !== undefined && scaling.increment > 0) {
      const a = scaling.increment / 2;
      const b = step - a;
      const discriminant = b * b + 4 * a * count;
      result =
        discriminant < 0
          ? 0
          : Math.floor((-b + Math.sqrt(discriminant)) / (2 * a));
    } else result = Math.floor(count / step);
    if (scaling.additiveEqn)
      result += evalExpression(scaling.additiveEqn, vars);
    if (scaling.max)
      result = Math.min(result, evaluateScaling(scaling.max, vars));
    return result;
  }
  // Runtime applies ceil before this multiplier's own nested multiplier/max.
  return evaluateScaling(
    { ...scaling, value: scaling.value },
    vars,
    0,
    Math.ceil,
  );
}

/**
 * Parse a game RecipeConditionEffect object into a map of condition -> ConditionEffect[].
 * This extracts the real multiplier values from game data so we don't rely on hardcoded tables.
 */
export function parseRecipeConditionEffects(
  conditionEffects: Record<
    string,
    { effects?: Array<{ kind: string; multiplier?: number; bonus?: number }> }
  >,
): Record<CraftingCondition, ConditionEffect[]> {
  const result: Record<CraftingCondition, ConditionEffect[]> = {
    neutral: [],
    positive: [],
    negative: [],
    veryPositive: [],
    veryNegative: [],
  };

  const conditions: CraftingCondition[] = [
    'neutral',
    'positive',
    'negative',
    'veryPositive',
    'veryNegative',
  ];
  for (const cond of conditions) {
    const data = conditionEffects[cond];
    if (!data?.effects) continue;
    result[cond] = data.effects
      .filter((e) => e && e.kind)
      .map((e) => {
        const effect: ConditionEffect = {
          kind: e.kind as ConditionEffect['kind'],
        };
        if (e.kind === 'chance') {
          effect.bonus = e.bonus;
        } else {
          effect.multiplier = e.multiplier;
        }
        return effect;
      });
  }

  return result;
}

/**
 * Get condition effects for a given condition and recipe type.
 * Hardcoded fallback table -- used when real game data is not available.
 */
export function getConditionEffects(
  conditionType: RecipeConditionEffectType,
  condition: CraftingCondition,
): ConditionEffect[] {
  // Default condition effects by type
  const effects: Record<
    RecipeConditionEffectType,
    Record<CraftingCondition, ConditionEffect[]>
  > = {
    perfectable: {
      neutral: [],
      positive: [{ kind: 'control', multiplier: 0.5 }],
      negative: [{ kind: 'control', multiplier: -0.5 }],
      veryPositive: [{ kind: 'control', multiplier: 1.0 }],
      veryNegative: [{ kind: 'control', multiplier: -1.0 }],
    },
    fuseable: {
      neutral: [],
      positive: [{ kind: 'intensity', multiplier: 0.5 }],
      negative: [{ kind: 'intensity', multiplier: -0.5 }],
      veryPositive: [{ kind: 'intensity', multiplier: 1.0 }],
      veryNegative: [{ kind: 'intensity', multiplier: -1.0 }],
    },
    flowing: {
      neutral: [],
      positive: [
        { kind: 'control', multiplier: 0.25 },
        { kind: 'intensity', multiplier: 0.25 },
      ],
      negative: [
        { kind: 'control', multiplier: -0.25 },
        { kind: 'intensity', multiplier: -0.25 },
      ],
      veryPositive: [
        { kind: 'control', multiplier: 0.5 },
        { kind: 'intensity', multiplier: 0.5 },
      ],
      veryNegative: [
        { kind: 'control', multiplier: -0.5 },
        { kind: 'intensity', multiplier: -0.5 },
      ],
    },
    energised: {
      neutral: [],
      positive: [{ kind: 'pool', multiplier: 0.7 }], // -30%
      negative: [{ kind: 'pool', multiplier: 1.3 }], // +30%
      veryPositive: [{ kind: 'pool', multiplier: 0.4 }], // -60%
      veryNegative: [{ kind: 'pool', multiplier: 1.6 }], // +60%
    },
    stable: {
      neutral: [],
      positive: [{ kind: 'stability', multiplier: 0.7 }], // -30%
      negative: [{ kind: 'stability', multiplier: 1.3 }], // +30%
      veryPositive: [{ kind: 'stability', multiplier: 0.4 }], // -60%
      veryNegative: [{ kind: 'stability', multiplier: 1.6 }], // +60%
    },
    fortuitous: {
      neutral: [],
      positive: [{ kind: 'chance', bonus: 0.25 }],
      negative: [{ kind: 'chance', bonus: -0.25 }],
      veryPositive: [{ kind: 'chance', bonus: 0.5 }],
      veryNegative: [{ kind: 'chance', bonus: -0.5 }],
    },
  };

  return effects[conditionType]?.[condition] || [];
}
