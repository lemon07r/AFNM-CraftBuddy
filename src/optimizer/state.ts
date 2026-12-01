/**
 * CraftBuddy - Crafting State Management
 *
 * Game-accurate state management for crafting optimization.
 * Based on authoritative CraftingStuff game source code.
 */

import { BuffDefinition, HarmonyData, ScalingVariables } from './gameTypes';
import { costMultiplier } from './costStats';

function legacyCost(value: number | undefined): number {
  return value === undefined || value === 0 ? 100 : value;
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys.map(
    (key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`,
  );
  return `{${parts.join(',')}}`;
}

export function cloneHarmonyData(hd: HarmonyData): HarmonyData {
  const clone: HarmonyData = {
    recommendedTechniqueTypes: [...hd.recommendedTechniqueTypes],
  };
  if (hd.forgeWorks) clone.forgeWorks = { ...hd.forgeWorks };
  if (hd.alchemicalArts)
    clone.alchemicalArts = {
      charges: [...hd.alchemicalArts.charges],
      lastCombo: [...hd.alchemicalArts.lastCombo],
    };
  if (hd.inscribedPatterns)
    clone.inscribedPatterns = {
      currentBlock: [...hd.inscribedPatterns.currentBlock],
      completedBlocks: hd.inscribedPatterns.completedBlocks,
      stacks: hd.inscribedPatterns.stacks,
    };
  if (hd.resonance) clone.resonance = { ...hd.resonance };
  // Enhancing Echo and Eccentric Decree were added in 0.7.5. Omitting them here
  // silently reset the player's attunement and focused bar on every state copy,
  // so the simulator could never plan more than one turn of either subsystem.
  // Found by the cross-engine differential corpus, which compares the harmony
  // subsystem field by field.
  if (hd.enhancingEcho) clone.enhancingEcho = { ...hd.enhancingEcho };
  if (hd.eccentricDecree) clone.eccentricDecree = { ...hd.eccentricDecree };
  if (hd.captivatingCadence)
    clone.captivatingCadence = { ...hd.captivatingCadence };
  if (hd.returningCycle) clone.returningCycle = { ...hd.returningCycle };
  if (hd.additionalData !== undefined) {
    clone.additionalData = JSON.parse(
      JSON.stringify(hd.additionalData),
    ) as Record<string, unknown>;
  }
  return clone;
}

const ownedTrackedBuffs = new WeakSet<TrackedBuff>();
const ownedNativeVariables = new WeakSet<Record<string, number>>();

function cloneTrackedBuff(buff: TrackedBuff): TrackedBuff {
  // These records (including internalState) were frozen by this function.
  // Reusing them keeps branch isolation without cloning them at every phase.
  if (ownedTrackedBuffs.has(buff)) return buff;
  const cloned: TrackedBuff = {
    name: buff.name,
    stacks: buff.stacks,
    definition: buff.definition,
  };
  if (buff.buffType !== undefined) {
    cloned.buffType = buff.buffType;
  }
  if (buff.internalState) {
    // 0.7.7 added per-instance buff state (True Bifang Flame's blaze, Flame of
    // the Azure Depths' stored Qi). Cloned per state copy so trigger writes on
    // one search branch never leak into another.
    cloned.internalState = Object.freeze({ ...buff.internalState });
  }
  ownedTrackedBuffs.add(cloned);
  return Object.freeze(cloned);
}

function cloneBuffMap(
  source: Map<string, TrackedBuff>,
): Map<string, TrackedBuff> {
  const cloned = new Map<string, TrackedBuff>();
  source.forEach((buff, key) => {
    cloned.set(key, cloneTrackedBuff(buff));
  });
  return cloned;
}

function cloneNativeVariables(
  source: Record<string, number> | undefined,
): Record<string, number> | undefined {
  if (!source) return undefined;
  if (ownedNativeVariables.has(source)) return source;
  const cloned: Record<string, number> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      cloned[key] = value;
    }
  }
  ownedNativeVariables.add(cloned);
  return Object.freeze(cloned) as Record<string, number>;
}

export enum BuffType {
  NONE = 0,
  CONTROL = 1, // +40% to control stat
  INTENSITY = 2, // +40% to intensity stat
}

/**
 * Active buff tracking with full buff data.
 */
export interface TrackedBuff {
  name: string;
  stacks: number;
  buffType?: string;
  /** Full buff definition for effect processing */
  definition?: BuffDefinition;
  /**
   * Live per-instance state written by `setState` effects and seeded from the
   * definition's `initialState` (0.7.7+). Keys share the eqn namespace with
   * crafting stats and buff names, so stat Scaling like
   * `{ value: 0.03, stat: 'control', scaling: 'blaze' }` reads them directly.
   */
  internalState?: Record<string, number>;
}

export interface CraftingStateData {
  /** Additive item-scaling stat; neutral is 0, not 100. */
  itemEffectiveness: number;
  qi: number;
  qiDroplets: number;
  maxQiDroplets: number;
  qiCostReduction: number;
  qiCostPenalty: number;
  stabilityCostReduction: number;
  stabilityCostPenalty: number;
  stability: number;
  /** Initial max stability from recipe */
  initialMaxStability: number;
  /** Accumulated stability penalty (max stability = initial - penalty) */
  stabilityPenalty: number;
  completion: number;
  perfection: number;
  /** Base crit chance percentage (0-100+). */
  critChance: number;
  /** Base crit multiplier percentage (e.g., 150 for 1.5x). */
  critMultiplier: number;
  overcrit: number;
  overcritCapBonus: number;
  refinementCritChance: number;
  /** Bonus added to technique success chance (0-1). */
  successChanceBonus: number;
  /** Flat Qi cost added after percentage modifiers. */
  poolCostFlat: number;
  /** Pool cost percentage modifier (100 = normal). */
  poolCostPercentage: number;
  /** Stability cost percentage modifier (100 = normal). */
  stabilityCostPercentage: number;
  /**
   * Legacy scoring/sim fast path for simple turn-based control buffs.
   * Arbitrary buffs (False Fusion, Soulflame, etc.) already flow through
   * `buffs` with full definitions — do not use these fields for new effects.
   */
  controlBuffTurns: number;
  /**
   * Legacy scoring/sim fast path for simple turn-based intensity buffs.
   * Prefer `buffs` + BuffDefinition.stats for gated/expression-driven buffs.
   */
  intensityBuffTurns: number;
  /** Multiplier for control buff (e.g., 1.4 for 40% boost) - read from game */
  controlBuffMultiplier: number;
  /** Multiplier for intensity buff (e.g., 1.4 for 40% boost) - read from game */
  intensityBuffMultiplier: number;
  /** Toxicity for alchemy crafting (0 for non-alchemy) */
  toxicity: number;
  /** Max toxicity threshold */
  maxToxicity: number;
  /** Map of skill keys to their current cooldown turns remaining */
  cooldowns: Map<string, number>;
  /**
   * Remaining craft-usable item counts keyed by normalized item name.
   * This is consumed by item actions during lookahead.
   */
  items: Map<string, number>;
  /** Pills consumed during the current turn (resets after a technique action). */
  consumedPillsThisTurn: number;
  /**
   * Active buffs with stacks and optional definitions.
   * Keyed by normalized buff name.
   */
  buffs: Map<string, TrackedBuff>;
  /** Harmony value (-100 to 100) for sublime crafts */
  harmony: number;
  /** Harmony read by the just-completed turn's forecast roll, before cleanup. */
  conditionGenerationHarmony?: number;
  /** Harmony type data for sublime craft mechanics */
  harmonyData?: HarmonyData;
  /** Current turn/step number */
  step: number;
  /** Completion bonus stacks (from exceeding completion thresholds) */
  completionBonus: number;
  /**
   * Optional native crafting variable snapshot seeded from ModAPI.
   * Used for deeper native availability prechecks.
   */
  nativeVariables?: Record<string, number>;
  history: string[];
}

/**
 * Immutable crafting state for optimization calculations.
 * All mutations return new state instances.
 *
 * Now game-accurate with proper buff tracking and completion bonus system.
 */
export class CraftingState implements CraftingStateData {
  readonly itemEffectiveness: number;
  readonly qi: number;
  readonly qiDroplets: number;
  readonly maxQiDroplets: number;
  readonly qiCostReduction: number;
  readonly qiCostPenalty: number;
  readonly stabilityCostReduction: number;
  readonly stabilityCostPenalty: number;
  readonly stability: number;
  readonly initialMaxStability: number;
  readonly stabilityPenalty: number;
  readonly completion: number;
  readonly perfection: number;
  readonly critChance: number;
  readonly critMultiplier: number;
  readonly overcrit: number;
  readonly overcritCapBonus: number;
  readonly refinementCritChance: number;
  readonly successChanceBonus: number;
  readonly poolCostFlat: number;
  readonly poolCostPercentage: number;
  readonly stabilityCostPercentage: number;
  /** @see CraftingStateData.controlBuffTurns legacy fast path note */
  readonly controlBuffTurns: number;
  /** @see CraftingStateData.intensityBuffTurns legacy fast path note */
  readonly intensityBuffTurns: number;
  readonly controlBuffMultiplier: number;
  readonly intensityBuffMultiplier: number;
  readonly toxicity: number;
  readonly maxToxicity: number;
  readonly cooldowns: Map<string, number>;
  readonly items: Map<string, number>;
  readonly consumedPillsThisTurn: number;
  readonly buffs: Map<string, TrackedBuff>;
  readonly harmony: number;
  readonly conditionGenerationHarmony?: number;
  readonly harmonyData?: HarmonyData;
  readonly step: number;
  readonly completionBonus: number;
  readonly nativeVariables?: Record<string, number>;
  readonly history: string[];

  private _cacheKey?: string;

  constructor(data: Partial<CraftingStateData> = {}) {
    this.itemEffectiveness = data.itemEffectiveness ?? 0;
    this.qi = data.qi ?? 0;
    this.qiDroplets = data.qiDroplets ?? 0;
    this.maxQiDroplets = data.maxQiDroplets ?? 0;
    // Old snapshot inputs remain readable; live extraction uses only the four
    // 0.7.17 channels. Percentage properties below are compatibility views.
    this.qiCostReduction =
      data.qiCostReduction ??
      Math.max(0, 100 - legacyCost(data.poolCostPercentage));
    this.qiCostPenalty =
      data.qiCostPenalty ??
      Math.max(0, legacyCost(data.poolCostPercentage) - 100);
    this.stabilityCostReduction =
      data.stabilityCostReduction ??
      Math.max(0, 100 - legacyCost(data.stabilityCostPercentage));
    this.stabilityCostPenalty =
      data.stabilityCostPenalty ??
      Math.max(0, legacyCost(data.stabilityCostPercentage) - 100);
    this.stability = data.stability ?? 0;
    this.initialMaxStability = data.initialMaxStability ?? 60;
    this.stabilityPenalty = data.stabilityPenalty ?? 0;
    this.completion = data.completion ?? 0;
    this.perfection = data.perfection ?? 0;
    this.critChance = data.critChance ?? 0;
    this.critMultiplier = data.critMultiplier ?? 150; // 150% = 1.5x multiplier
    this.overcrit = data.overcrit ?? 0;
    this.overcritCapBonus = data.overcritCapBonus ?? 0;
    this.refinementCritChance = data.refinementCritChance ?? 0;
    this.successChanceBonus = data.successChanceBonus ?? 0;
    this.poolCostFlat = data.poolCostFlat ?? 0;
    this.poolCostPercentage =
      costMultiplier(this.qiCostReduction, this.qiCostPenalty) * 100;
    this.stabilityCostPercentage =
      costMultiplier(this.stabilityCostReduction, this.stabilityCostPenalty) *
      100;
    this.controlBuffTurns = data.controlBuffTurns ?? 0;
    this.intensityBuffTurns = data.intensityBuffTurns ?? 0;
    this.controlBuffMultiplier = data.controlBuffMultiplier ?? 1.4;
    this.intensityBuffMultiplier = data.intensityBuffMultiplier ?? 1.4;
    this.toxicity = data.toxicity ?? 0;
    this.maxToxicity = data.maxToxicity ?? 100;
    this.cooldowns = data.cooldowns ? new Map(data.cooldowns) : new Map();
    this.items = data.items ? new Map(data.items) : new Map();
    this.consumedPillsThisTurn = data.consumedPillsThisTurn ?? 0;
    if (data.buffs) {
      this.buffs = cloneBuffMap(data.buffs);
    } else {
      this.buffs = new Map();
    }
    this.harmony = data.harmony ?? 0;
    this.conditionGenerationHarmony = data.conditionGenerationHarmony;
    this.harmonyData = data.harmonyData
      ? cloneHarmonyData(data.harmonyData)
      : undefined;
    this.step = data.step ?? 0;
    this.completionBonus = data.completionBonus ?? 0;
    this.nativeVariables = cloneNativeVariables(data.nativeVariables);
    this.history = data.history ? [...data.history] : [];
  }

  /**
   * Get the current max stability (initial - penalty).
   * This matches game's calculation.
   */
  get maxStability(): number {
    return Math.max(0, this.initialMaxStability - this.stabilityPenalty);
  }

  /**
   * Create a copy with optional overrides
   */
  copy(overrides: Partial<CraftingStateData> = {}): CraftingState {
    const newInitialMaxStability =
      overrides.initialMaxStability ?? this.initialMaxStability;
    return new CraftingState({
      itemEffectiveness: overrides.itemEffectiveness ?? this.itemEffectiveness,
      qi: overrides.qi ?? this.qi,
      qiDroplets: overrides.qiDroplets ?? this.qiDroplets,
      maxQiDroplets: overrides.maxQiDroplets ?? this.maxQiDroplets,
      qiCostReduction:
        overrides.qiCostReduction ??
        (overrides.poolCostPercentage !== undefined
          ? Math.max(0, 100 - legacyCost(overrides.poolCostPercentage))
          : this.qiCostReduction),
      qiCostPenalty:
        overrides.qiCostPenalty ??
        (overrides.poolCostPercentage !== undefined
          ? Math.max(0, legacyCost(overrides.poolCostPercentage) - 100)
          : this.qiCostPenalty),
      stabilityCostReduction:
        overrides.stabilityCostReduction ??
        (overrides.stabilityCostPercentage !== undefined
          ? Math.max(0, 100 - legacyCost(overrides.stabilityCostPercentage))
          : this.stabilityCostReduction),
      stabilityCostPenalty:
        overrides.stabilityCostPenalty ??
        (overrides.stabilityCostPercentage !== undefined
          ? Math.max(0, legacyCost(overrides.stabilityCostPercentage) - 100)
          : this.stabilityCostPenalty),
      stability: overrides.stability ?? this.stability,
      initialMaxStability: newInitialMaxStability,
      stabilityPenalty: overrides.stabilityPenalty ?? this.stabilityPenalty,
      completion: overrides.completion ?? this.completion,
      perfection: overrides.perfection ?? this.perfection,
      critChance: overrides.critChance ?? this.critChance,
      critMultiplier: overrides.critMultiplier ?? this.critMultiplier,
      overcrit: overrides.overcrit ?? this.overcrit,
      overcritCapBonus: overrides.overcritCapBonus ?? this.overcritCapBonus,
      refinementCritChance:
        overrides.refinementCritChance ?? this.refinementCritChance,
      successChanceBonus:
        overrides.successChanceBonus ?? this.successChanceBonus,
      poolCostFlat: overrides.poolCostFlat ?? this.poolCostFlat,
      poolCostPercentage:
        overrides.poolCostPercentage ?? this.poolCostPercentage,
      stabilityCostPercentage:
        overrides.stabilityCostPercentage ?? this.stabilityCostPercentage,
      controlBuffTurns: overrides.controlBuffTurns ?? this.controlBuffTurns,
      intensityBuffTurns:
        overrides.intensityBuffTurns ?? this.intensityBuffTurns,
      controlBuffMultiplier:
        overrides.controlBuffMultiplier ?? this.controlBuffMultiplier,
      intensityBuffMultiplier:
        overrides.intensityBuffMultiplier ?? this.intensityBuffMultiplier,
      toxicity: overrides.toxicity ?? this.toxicity,
      maxToxicity: overrides.maxToxicity ?? this.maxToxicity,
      cooldowns: overrides.cooldowns ?? this.cooldowns,
      items: overrides.items ?? this.items,
      consumedPillsThisTurn:
        overrides.consumedPillsThisTurn ?? this.consumedPillsThisTurn,
      buffs: overrides.buffs ?? this.buffs,
      harmony: overrides.harmony ?? this.harmony,
      conditionGenerationHarmony:
        overrides.conditionGenerationHarmony ?? this.conditionGenerationHarmony,
      harmonyData: overrides.harmonyData ?? this.harmonyData,
      step: overrides.step ?? this.step,
      completionBonus: overrides.completionBonus ?? this.completionBonus,
      nativeVariables: overrides.nativeVariables ?? this.nativeVariables,
      history: overrides.history ?? this.history,
    });
  }

  /** Get current stacks for a normalized buff name */
  getBuffStacks(buffName: string): number {
    return this.buffs.get(buffName)?.stacks ?? 0;
  }

  /** Get a tracked buff by name */
  getBuff(buffName: string): TrackedBuff | undefined {
    return this.buffs.get(buffName);
  }

  /** Check if a buff is active */
  hasBuff(buffName: string): boolean {
    const buff = this.buffs.get(buffName);
    return buff !== undefined && buff.stacks > 0;
  }

  /**
   * Get effective control value with buff applied.
   * Uses the buff multiplier read from game data.
   */
  getControl(baseControl: number): number {
    if (this.controlBuffTurns > 0) {
      return Math.floor(baseControl * this.controlBuffMultiplier);
    }
    return baseControl;
  }

  /**
   * Get effective intensity value with buff applied.
   * Uses the buff multiplier read from game data.
   */
  getIntensity(baseIntensity: number): number {
    if (this.intensityBuffTurns > 0) {
      return Math.floor(baseIntensity * this.intensityBuffMultiplier);
    }
    return baseIntensity;
  }

  /**
   * Check if both targets have been reached
   */
  targetsMet(targetCompletion: number, targetPerfection: number): boolean {
    return (
      this.completion >= targetCompletion && this.perfection >= targetPerfection
    );
  }

  /**
   * Get total of completion and perfection
   */
  getTotal(): number {
    return this.completion + this.perfection;
  }

  /**
   * Check if control buff is active
   */
  hasControlBuff(): boolean {
    return this.controlBuffTurns > 0;
  }

  /**
   * Check if intensity buff is active
   */
  hasIntensityBuff(): boolean {
    return this.intensityBuffTurns > 0;
  }

  /**
   * Check if a skill is on cooldown
   */
  isOnCooldown(skillKey: string): boolean {
    return (this.cooldowns.get(skillKey) ?? 0) > 0;
  }

  /**
   * Get remaining cooldown for a skill
   */
  getCooldown(skillKey: string): number {
    return this.cooldowns.get(skillKey) ?? 0;
  }

  /**
   * Check if toxicity is at dangerous levels (>= 80% of max)
   */
  hasDangerousToxicity(): boolean {
    return this.maxToxicity > 0 && this.toxicity >= this.maxToxicity * 0.8;
  }

  /**
   * Create a cache key for memoization.
   * Includes all state that affects skill outcomes:
   * - Resources: qi, stability, stabilityPenalty, toxicity
   * - Buffs: all tracked buffs with stacks
   * - Cooldowns: which skills are available
   * - Modifiers: crit, success, flat/percentage costs
   * - Completion bonus (affects control calculations)
   */
  getCacheKey(): string {
    if (this._cacheKey) {
      return this._cacheKey;
    }

    // Convert cooldowns to a sorted string for consistent caching
    const cooldownStr = Array.from(this.cooldowns.entries())
      .filter(([_, v]) => v > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v}`)
      .join(',');
    const itemStr = Array.from(this.items.entries())
      .filter(([_, v]) => v > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v}`)
      .join(',');

    // Include buff multipliers in cache key - different multipliers produce different gains
    // Round multipliers to 2 decimal places to avoid floating point comparison issues
    const ctrlMult =
      this.controlBuffTurns > 0 ? this.controlBuffMultiplier.toFixed(2) : '0';
    const intMult =
      this.intensityBuffTurns > 0
        ? this.intensityBuffMultiplier.toFixed(2)
        : '0';

    // Include all tracked buffs (sorted) because they can:
    // - gate skill availability (requirements)
    // - scale skill gains (per-stack effects)
    // - provide stat modifiers
    // Buff internal state (0.7.7+ trigger-written values like True Bifang
    // Flame's blaze) changes stat scaling, so it must be part of the key or
    // states that differ only there would collide in the transposition table.
    const buffStr = Array.from(this.buffs.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => {
        const base = `${k}:${v.stacks}`;
        if (!v.internalState) {
          return base;
        }
        const stateKeys = Object.keys(v.internalState);
        if (stateKeys.length === 0) {
          return base;
        }
        stateKeys.sort();
        const parts = stateKeys.map(
          (stateKey) => `${stateKey}=${v.internalState![stateKey]}`,
        );
        return `${base}{${parts.join(';')}}`;
      })
      .join(',');

    // Include crit/success values because they change expected gains for most techniques.
    const critChanceKey = Math.floor(this.critChance);
    const critMultKey = Math.floor(this.critMultiplier);
    const successBonusKey = this.successChanceBonus.toFixed(3);

    // Include cost modifiers
    const poolCostFlatKey = this.poolCostFlat;
    const poolCostKey = `${this.qiCostReduction}:${this.qiCostPenalty}:${this.qiDroplets}:${this.maxQiDroplets}`;
    const stabCostKey = `${this.stabilityCostReduction}:${this.stabilityCostPenalty}:${this.itemEffectiveness}`;

    // Include completion bonus stacks (0.7.10: +10 Perfection Boost each)
    const compBonusKey = this.completionBonus;

    // Include initial max stability + harmony fields to avoid cache collisions between
    // states that have different future trajectories but identical visible resources.
    const harmonyDataKey = this.harmonyData
      ? stableStringify(this.harmonyData)
      : '';
    const nativeVarsKey = this.nativeVariables
      ? stableStringify(this.nativeVariables)
      : '';
    this._cacheKey = `${this.qi}:${this.stability}:${this.initialMaxStability}:${this.stabilityPenalty}:${this.controlBuffTurns}:${ctrlMult}:${this.intensityBuffTurns}:${intMult}:${this.toxicity}:${this.harmony}:${harmonyDataKey}:${critChanceKey}:${critMultKey}:${successBonusKey}:${poolCostFlatKey}:${poolCostKey}:${stabCostKey}:${compBonusKey}:${nativeVarsKey}:${this.consumedPillsThisTurn}:${cooldownStr}:${itemStr}:${buffStr}`;
    if (
      this.conditionGenerationHarmony !== undefined &&
      this.conditionGenerationHarmony !== this.harmony
    )
      this._cacheKey += `:${this.conditionGenerationHarmony}`;
    // Base stats are fixed within a search; changing buffs/cycle state already
    // distinguish branches above. Include nonzero base values for cross-step
    // reuse, without changing any legacy zero-stat key.
    if (this.overcrit || this.overcritCapBonus || this.refinementCritChance)
      this._cacheKey += `:crit=${this.overcrit},${this.overcritCapBonus},${this.refinementCritChance}`;
    return this._cacheKey;
  }

  toString(): string {
    return `Qi: ${this.qi}, Stability: ${this.stability}, Completion: ${this.completion}, Perfection: ${this.perfection}`;
  }
}

/**
 * Options for creating a CraftingState from game data.
 */
export interface CreateStateOptions {
  itemEffectiveness?: number;
  qiDroplets?: number;
  maxQiDroplets?: number;
  qiCostReduction?: number;
  qiCostPenalty?: number;
  stabilityCostReduction?: number;
  stabilityCostPenalty?: number;
  pool: number;
  stability: number;
  initialMaxStability: number;
  stabilityPenalty?: number;
  completion: number;
  perfection: number;
  controlBuffTurns?: number;
  intensityBuffTurns?: number;
  controlBuffMultiplier?: number;
  intensityBuffMultiplier?: number;
  toxicity?: number;
  maxToxicity?: number;
  cooldowns?: Map<string, number>;
  items?: Map<string, number>;
  consumedPillsThisTurn?: number;
  buffs?: Map<string, TrackedBuff>;
  critChance?: number;
  critMultiplier?: number;
  overcrit?: number;
  overcritCapBonus?: number;
  refinementCritChance?: number;
  successChanceBonus?: number;
  poolCostFlat?: number;
  poolCostPercentage?: number;
  stabilityCostPercentage?: number;
  harmony?: number;
  harmonyData?: HarmonyData;
  step?: number;
  completionBonus?: number;
  nativeVariables?: Record<string, number>;
}

/**
 * Create a CraftingState from game's ProgressState and buff data.
 */
export function createStateFromGame(opts: CreateStateOptions): CraftingState {
  return new CraftingState({
    itemEffectiveness: opts.itemEffectiveness,
    qi: opts.pool,
    qiDroplets: opts.qiDroplets,
    maxQiDroplets: opts.maxQiDroplets,
    qiCostReduction: opts.qiCostReduction,
    qiCostPenalty: opts.qiCostPenalty,
    stabilityCostReduction: opts.stabilityCostReduction,
    stabilityCostPenalty: opts.stabilityCostPenalty,
    stability: opts.stability,
    initialMaxStability: opts.initialMaxStability,
    stabilityPenalty: opts.stabilityPenalty ?? 0,
    completion: opts.completion,
    perfection: opts.perfection,
    controlBuffTurns: opts.controlBuffTurns ?? 0,
    intensityBuffTurns: opts.intensityBuffTurns ?? 0,
    controlBuffMultiplier: opts.controlBuffMultiplier ?? 1.4,
    intensityBuffMultiplier: opts.intensityBuffMultiplier ?? 1.4,
    toxicity: opts.toxicity ?? 0,
    maxToxicity: opts.maxToxicity ?? 100,
    cooldowns: opts.cooldowns ?? new Map(),
    items: opts.items ?? new Map(),
    consumedPillsThisTurn: opts.consumedPillsThisTurn ?? 0,
    buffs: opts.buffs ?? new Map(),
    critChance: opts.critChance ?? 0,
    critMultiplier: opts.critMultiplier ?? 150,
    overcrit: opts.overcrit ?? 0,
    overcritCapBonus: opts.overcritCapBonus ?? 0,
    refinementCritChance: opts.refinementCritChance ?? 0,
    successChanceBonus: opts.successChanceBonus ?? 0,
    poolCostFlat: opts.poolCostFlat ?? 0,
    poolCostPercentage: opts.poolCostPercentage ?? 100,
    stabilityCostPercentage: opts.stabilityCostPercentage ?? 100,
    harmony: opts.harmony ?? 0,
    harmonyData: opts.harmonyData,
    step: opts.step ?? 0,
    completionBonus: opts.completionBonus ?? 0,
    nativeVariables: opts.nativeVariables,
    history: [],
  });
}

/**
 * Build ScalingVariables from a CraftingState and config.
 * Used for evaluating Scaling expressions.
 */
export interface BuildScalingVariableExtras {
  completionBoost?: number;
  perfectionBoost?: number;
  stabilityBoost?: number;
  qiBoost?: number;
  resistance?: number;
  charismaMultiplier?: number;
}

export function buildScalingVariables(
  state: CraftingState,
  baseControl: number,
  baseIntensity: number,
  maxPool: number,
  extras?: BuildScalingVariableExtras,
): ScalingVariables {
  // 0.7.10: Completion Bonus no longer scales control; it grants +10
  // Perfection Boost per stack, applied to positive perfection gains.
  return {
    control: state.getControl(baseControl),
    intensity: state.getIntensity(baseIntensity),
    critchance: state.critChance,
    critmultiplier: state.critMultiplier,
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
    maxpool: maxPool,
    toxicity: state.toxicity,
    maxtoxicity: state.maxToxicity,
    resistance: extras?.resistance ?? 0,
    charismaMultiplier: extras?.charismaMultiplier ?? 1,
    itemEffectiveness: state.itemEffectiveness,
    pillsPerRound: 1,
    poolCostFlat: state.poolCostFlat,
    poolCostPercentage: state.poolCostPercentage,
    stabilityCostPercentage: state.stabilityCostPercentage,
    successChanceBonus: state.successChanceBonus,
    stacks: 0, // Set per-buff when evaluating buff effects
    completionBoost: extras?.completionBoost ?? 0,
    perfectionBoost:
      (extras?.perfectionBoost ?? 0) + state.completionBonus * 10,
    stabilityBoost: extras?.stabilityBoost ?? 0,
    qiBoost: extras?.qiBoost ?? 0,
  };
}
