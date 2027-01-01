/**
 * CraftBuddy - Craft-state extraction.
 *
 * Turns raw AFNM runtime shapes (progress state, buffs, techniques, inventory,
 * native crafting variables) into the optimizer's own vocabulary, and provides
 * the canonical serializers the state-signature seam depends on.
 *
 * Every function here is a pure function of its arguments: it reads no
 * craft-session state and mutates nothing beyond the shared diagnostics
 * counters. `index.ts` decides *when* extraction happens; this module owns *how*
 * a runtime shape is read.
 *
 * Extracted verbatim from `src/modContent/index.ts` during the 6.0.0 split.
 */

import type {
  CraftingBuff,
  CraftingCondition,
  CraftingEntity,
  CraftingPillItem,
  CraftingReagentItem,
  CraftingRecipeStats,
  CraftingTechnique,
  KnownCraftingTechnique,
  ProgressState,
  RecipeItem,
  RootState,
} from 'afnm-types';
import {
  bandThreshold,
  BuffType,
  getBonusAndChance,
  type SkillDefinition,
  type SkillMastery,
  type BuffDefinition,
  type TrackedBuff,
} from '../optimizer';

import {
  integrationDiagnostics,
  type CompletionBonusSource,
} from './craftSession';
import {
  computeEffectivePillToxicity,
  isReagentAllowedForRecipeRealm,
} from './nativeAutoUse';
import {
  getModApiCompletionBonusBuffKey,
  getModApiTechniqueFromKnownResolver,
  normalizeBuffKey,
} from './modApiProviders';
import { shouldUseCapAsTargetFallback } from './craftingContext';
import {
  buildKnownCraftingTechniqueNameMap,
  resolveLiveCraftingTechnique,
} from './techniqueResolution';
import { debugLog } from '../utils/debug';
import { parseGameNumber } from '../utils/largeNumbers';

/** Raw entity stats, before the optimizer folds held buff contributions. */
export function extractOvercritStats(
  stats:
    | {
        overcrit?: unknown;
        overcritCapBonus?: unknown;
        refinementCritChance?: unknown;
      }
    | undefined,
): {
  overcrit: number;
  overcritCapBonus: number;
  refinementCritChance: number;
} {
  return {
    overcrit: parseGameNumber(stats?.overcrit, 0),
    overcritCapBonus: parseGameNumber(stats?.overcritCapBonus, 0),
    refinementCritChance: parseGameNumber(stats?.refinementCritChance, 0),
  };
}

/** Preserve the live definition and instance state, including companion uses. */
export function extractTrackedBuffs(
  buffs: readonly CraftingBuff[] | undefined,
): Map<string, TrackedBuff> {
  const extracted = new Map<string, TrackedBuff>();
  for (const buff of buffs ?? []) {
    const key = normalizeBuffKey(buff?.name);
    // Runtime keeps nonpositive createBuff results held: ordinary effects,
    // flags and companion prevention/interception can still apply.
    const stacks = buff?.stacks ?? 0;
    if (!key || !Number.isFinite(stacks)) continue;
    const internalState: Record<string, number> = {};
    const { internalState: liveState, stacks: _stacks, ...definition } = buff;
    for (const [stateKey, value] of Object.entries(liveState ?? {})) {
      const numeric = Number(value);
      if (stateKey && Number.isFinite(numeric))
        internalState[stateKey] = numeric;
    }
    extracted.set(key, {
      name: buff.name,
      stacks,
      buffType: buff.buffType,
      // Runtime conditions/effects include more kinds than the local union.
      // Keep the payload intact; the pure executor narrows supported kinds.
      definition: {
        ...definition,
        effects: buff.effects ?? [],
      } as unknown as BuffDefinition,
      internalState: Object.keys(internalState).length
        ? internalState
        : undefined,
    });
  }
  return extracted;
}

export function serializeCraftingBuffs(
  buffs: CraftingBuff[] | undefined | null,
): string {
  if (!buffs?.length) {
    return 'none';
  }

  return buffs
    .map((buff) => {
      const name = String(buff?.name || '')
        .trim()
        .toLowerCase();
      const stacks = Number(buff?.stacks ?? 0) || 0;
      // 0.7.7+ buffs carry trigger-written internal state (e.g. True Bifang
      // Flame's blaze) that changes stat scaling without touching stacks; the
      // fingerprint must move with it or the optimizer keeps stale results.
      const internalState = (buff as { internalState?: unknown } | undefined)
        ?.internalState;
      if (!internalState || typeof internalState !== 'object') {
        return `${name}:${stacks}`;
      }
      const statePart = Object.entries(internalState as Record<string, unknown>)
        .filter(
          (entry): entry is [string, number] =>
            typeof entry[1] === 'number' && Number.isFinite(entry[1]),
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([stateKey, stateValue]) => `${stateKey}=${stateValue}`)
        .join(',');
      return statePart
        ? `${name}:${stacks}{${statePart}}`
        : `${name}:${stacks}`;
    })
    .filter(Boolean)
    .sort()
    .join('|');
}

export function serializeTechniqueCooldowns(
  techniques: CraftingTechnique[] | undefined,
): string {
  if (!techniques?.length) {
    return 'none';
  }

  return (
    techniques
      .map((technique) => {
        const key = String(technique?.name || '')
          .toLowerCase()
          .trim()
          .replace(/\s+/g, '_');
        const cooldown = Number(technique?.currentCooldown || 0) || 0;
        return key && cooldown > 0 ? `${key}:${cooldown}` : null;
      })
      .filter((entry): entry is string => Boolean(entry))
      .sort()
      .join('|') || 'none'
  );
}

export function serializeQuickAccessInventory(
  quickAccess: (string | undefined)[] | undefined,
  inventoryItems: InventoryItemLike[] | undefined,
): string {
  if (!inventoryItems?.length || !quickAccess?.length) {
    return 'none';
  }

  return quickAccess
    .filter(Boolean)
    .map((name) => {
      let total = 0;
      for (const item of inventoryItems) {
        if (item?.name === name) {
          total += Number(item.stacks ?? 0) || 0;
        }
      }
      return `${String(name).toLowerCase()}:${total}`;
    })
    .join('|');
}

export function computeObservedMaxStability(
  progressState: ProgressState | null | undefined,
  maxStabilityTarget: number,
  fallbackValue: number,
): number {
  const stabilityPenalty = parseGameNumber(
    (progressState as any)?.stabilityPenalty,
    0,
  );

  if (maxStabilityTarget > 0) {
    return Math.max(0, maxStabilityTarget - stabilityPenalty);
  }

  return fallbackValue;
}

/**
 * Extract buff information from game's CraftingBuff array.
 */
export function extractBuffInfo(buffs: CraftingBuff[] | undefined): {
  controlBuffTurns: number;
  intensityBuffTurns: number;
  controlBuffMultiplier: number;
  intensityBuffMultiplier: number;
} {
  let controlBuffTurns = 0;
  let intensityBuffTurns = 0;
  let controlBuffMultiplier = 1.4;
  let intensityBuffMultiplier = 1.4;

  if (!buffs)
    return {
      controlBuffTurns,
      intensityBuffTurns,
      controlBuffMultiplier,
      intensityBuffMultiplier,
    };

  for (const buff of buffs) {
    const name = (buff.name || '').toLowerCase();
    const stacks = buff.stacks || 0;

    if (name.includes('control') || name.includes('inner focus')) {
      controlBuffTurns = Math.max(controlBuffTurns, stacks);
      if (buff.stats?.control?.value !== undefined) {
        controlBuffMultiplier = 1 + buff.stats.control.value;
      }
    }
    if (name.includes('intensity') || name.includes('inner fire')) {
      intensityBuffTurns = Math.max(intensityBuffTurns, stacks);
      if (buff.stats?.intensity?.value !== undefined) {
        intensityBuffMultiplier = 1 + buff.stats.intensity.value;
      }
    }
  }

  return {
    controlBuffTurns,
    intensityBuffTurns,
    controlBuffMultiplier,
    intensityBuffMultiplier,
  };
}

/**
 * Extract mastery data from a technique's mastery array.
 *
 * Preserve raw mastery entries for the simulator's ordered mastery phase.
 */
export function extractMasteryData(mastery: any[] | undefined): {
  bonuses: SkillMastery;
  masteryEntries: any[];
} {
  const bonuses: SkillMastery = {};
  const masteryEntries: any[] = [];

  if (!mastery || mastery.length === 0) return { bonuses, masteryEntries };

  for (const m of mastery) {
    if (!m) continue;
    masteryEntries.push(m);

    switch (m.kind) {
      case 'control':
        bonuses.controlBonus =
          (1 + (bonuses.controlBonus || 0)) * (1 + (m.percentage || 0) / 100) -
          1;
        break;
      case 'intensity':
        bonuses.intensityBonus =
          (1 + (bonuses.intensityBonus || 0)) *
            (1 + (m.percentage || 0) / 100) -
          1;
        break;
      case 'poolcost':
        bonuses.poolCostReduction =
          (bonuses.poolCostReduction || 0) + (m.change || 0);
        break;
      case 'stabilitycost':
        bonuses.stabilityCostReduction =
          (bonuses.stabilityCostReduction || 0) + (m.change || 0);
        break;
      case 'successchance':
        bonuses.successChanceBonus =
          (bonuses.successChanceBonus || 0) + (m.change || 0);
        break;
      case 'critchance':
        bonuses.critChanceBonus =
          (bonuses.critChanceBonus || 0) + (m.percentage || 0);
        break;
      case 'critmultiplier':
        bonuses.critMultiplierBonus =
          (bonuses.critMultiplierBonus || 0) + (m.percentage || 0);
        break;
    }
  }

  return { bonuses, masteryEntries };
}

export function normalizeChance(value: number | undefined): number {
  if (!value || !Number.isFinite(value)) return 0;
  return value > 1 ? value / 100 : value;
}

export function normalizeRuntimeCostPercentage(raw: unknown): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return 100;
  }
  // Game runtime can report 0 as the neutral "no modifier" baseline.
  // Optimizer internals use 100 as the neutral percentage.
  if (parsed === 0) {
    return 100;
  }
  return parsed;
}

export function normalizeConditionKey(
  condition: string | undefined,
): CraftingCondition {
  const value = String(condition || '')
    .toLowerCase()
    .trim();
  switch (value) {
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
    case 'excellent':
    case 'brilliant':
      return 'veryPositive';
    case 'verynegative':
    case 'corrupted':
      return 'veryNegative';
    default:
      return 'neutral';
  }
}

export function toFinitePositiveNumber(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : undefined;
  if (parsed === undefined || !Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return parsed;
}

export function toFiniteNumber(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : undefined;
  if (parsed === undefined || !Number.isFinite(parsed)) {
    return undefined;
  }
  return parsed;
}

export function parsePositiveGameNumber(value: unknown): number | undefined {
  const parsed = parseGameNumber(value, Number.NaN);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return parsed;
}

export function findPositiveGameNumber(
  candidates: unknown[],
): number | undefined {
  for (const candidate of candidates) {
    const parsed = parsePositiveGameNumber(candidate);
    if (parsed !== undefined) {
      return parsed;
    }
  }
  return undefined;
}

export function pickPositiveGameNumber(
  candidates: unknown[],
  fallback: number,
): number {
  return findPositiveGameNumber(candidates) ?? fallback;
}

export function resolveDomProgressTarget(params: {
  domTarget: number | undefined;
  cap: number | undefined;
  recipe: RecipeItem | undefined;
  recipeStats: CraftingRecipeStats | undefined;
}): number | undefined {
  const { domTarget, cap, recipe, recipeStats } = params;
  if (domTarget === undefined || domTarget <= 0) {
    return undefined;
  }
  if (
    cap !== undefined &&
    shouldUseCapAsTargetFallback({ recipe, recipeStats })
  ) {
    return cap;
  }
  return domTarget;
}

export interface DomTargetFallbackInput {
  hasExplicitCompletionTarget: boolean;
  hasExplicitPerfectionTarget: boolean;
  hasExplicitStabilityTarget: boolean;
  targetCompletion: number;
  targetPerfection: number;
  targetStability: number;
  currentMaxStability: number;
  stabilityPenalty: number;
  domCompletionTarget?: number;
  domPerfectionTarget?: number;
  domStabilityTarget?: number;
  maxCompletionCap?: number;
  maxPerfectionCap?: number;
  recipe?: RecipeItem;
  recipeStats?: CraftingRecipeStats;
}

export interface DomTargetFallbackResult {
  targetCompletion: number;
  targetPerfection: number;
  targetStability: number;
  currentMaxStability: number;
  updated: boolean;
}

/**
 * Fill only *missing* craft targets from the DOM HUD.
 *
 * The game HUD displays `current / Math.min(nextThreshold, flatCap) (flatCap)`,
 * so once a bar crosses band 1 its DOM denominator jumps to band 2 (`nextThreshold`).
 * Authoritative targets from Redux `recipeStats` or `recipe` must therefore
 * never be overwritten by DOM values. Similarly, the DOM stability denominator
 * is `currentMaxStability` (already reduced by `stabilityPenalty`), not
 * `initialMaxStability`.
 */
export function resolveCraftTargetsWithDomFallback(
  input: DomTargetFallbackInput,
): DomTargetFallbackResult {
  let targetCompletion = input.targetCompletion;
  let targetPerfection = input.targetPerfection;
  let targetStability = input.targetStability;
  let currentMaxStability = input.currentMaxStability;
  let updated = false;

  if (!input.hasExplicitCompletionTarget) {
    const domCompletionTarget = resolveDomProgressTarget({
      domTarget: input.domCompletionTarget,
      cap: input.maxCompletionCap,
      recipe: input.recipe,
      recipeStats: input.recipeStats,
    });
    if (
      domCompletionTarget !== undefined &&
      domCompletionTarget > 0 &&
      domCompletionTarget !== targetCompletion
    ) {
      targetCompletion = domCompletionTarget;
      updated = true;
    }
  }

  if (!input.hasExplicitPerfectionTarget) {
    const domPerfectionTarget = resolveDomProgressTarget({
      domTarget: input.domPerfectionTarget,
      cap: input.maxPerfectionCap,
      recipe: input.recipe,
      recipeStats: input.recipeStats,
    });
    if (
      domPerfectionTarget !== undefined &&
      domPerfectionTarget > 0 &&
      domPerfectionTarget !== targetPerfection
    ) {
      targetPerfection = domPerfectionTarget;
      updated = true;
    }
  }

  if (
    !input.hasExplicitStabilityTarget &&
    input.domStabilityTarget !== undefined &&
    input.domStabilityTarget > 0
  ) {
    if (input.domStabilityTarget !== currentMaxStability) {
      currentMaxStability = input.domStabilityTarget;
      updated = true;
    }
    const reconstructedStability =
      input.domStabilityTarget + Math.max(0, input.stabilityPenalty);
    if (reconstructedStability !== targetStability) {
      targetStability = reconstructedStability;
      updated = true;
    }
  }

  return {
    targetCompletion,
    targetPerfection,
    targetStability,
    currentMaxStability,
    updated,
  };
}

export function sanitizeNativeCraftingVariables(
  raw: unknown,
): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }

  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = toFiniteNumber(value);
    if (parsed !== undefined) {
      result[key] = parsed;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function resolveNativeCraftingVariables(
  entity: CraftingEntity,
  progressState: ProgressState,
  recipeStats?: CraftingRecipeStats,
): Record<string, number> | undefined {
  if (!recipeStats) {
    return undefined;
  }

  const modUtils = (window as any)?.modAPI?.utils;
  if (typeof modUtils?.getVariablesFromCraftingEntity !== 'function') {
    return undefined;
  }

  try {
    const raw = modUtils.getVariablesFromCraftingEntity(
      entity,
      recipeStats,
      progressState,
    );
    const sanitized = sanitizeNativeCraftingVariables(raw);
    if (sanitized) {
      integrationDiagnostics.usingModApiCraftingVariableResolver = true;
      return sanitized;
    }
  } catch (error) {
    console.warn(
      '[CraftBuddy] ModAPI variable resolver failed, using local variable fallback:',
      error,
    );
  }

  return undefined;
}

export function resolveMaxToxicityCap(
  realm: string | undefined,
  fallbackValue: number,
): number {
  const modUtils = (window as any)?.modAPI?.utils;
  if (!realm || typeof modUtils?.getMaxToxicity !== 'function') {
    return fallbackValue;
  }

  try {
    const nativeCap = toFinitePositiveNumber(modUtils.getMaxToxicity(realm));
    if (nativeCap !== undefined) {
      integrationDiagnostics.usingModApiMaxToxicityGetter = true;
      return nativeCap;
    }
  } catch (error) {
    console.warn(
      '[CraftBuddy] ModAPI max toxicity getter failed, using local fallback:',
      error,
    );
  }

  return fallbackValue;
}

export function extractCapCandidate(
  source: any,
  keys: string[],
): number | undefined {
  for (const key of keys) {
    const raw = source?.[key];
    if (raw === undefined || raw === null) continue;

    if (typeof raw === 'object') {
      const nested =
        toFinitePositiveNumber(raw.flat) ??
        toFinitePositiveNumber(raw.value) ??
        toFinitePositiveNumber(raw.max) ??
        toFinitePositiveNumber(raw.cap);
      if (nested !== undefined) {
        return nested;
      }
      continue;
    }

    const parsed = toFinitePositiveNumber(raw);
    if (parsed !== undefined) {
      return parsed;
    }
  }
  return undefined;
}

/** Far beyond any reachable band: each one is 1.3x wider than the last. */
const UNBOUNDED_CAP_BANDS = 30;

/**
 * A finite stand-in for an unlimited bar. Tournament pieces are judged on every
 * Perfection band, so treating their cap as unknown would price extra bands at
 * nothing. A finite number also survives JSON snapshots and worker messages.
 */
export function unboundedCap(bandWidth: number): number {
  return bandThreshold(bandWidth, UNBOUNDED_CAP_BANDS);
}

export function extractCompletionBonusStacks(
  buffs: CraftingBuff[] | undefined,
  completion: number,
  completionTarget: number,
): { stacks: number; source: CompletionBonusSource; mismatch: boolean } {
  const expectedFromProgress =
    completionTarget > 0
      ? Math.max(
          0,
          getBonusAndChance(completion, completionTarget).guaranteed - 1,
        )
      : undefined;

  let stacksFromBuff: number | undefined = undefined;
  const completionBonusBuffKey = getModApiCompletionBonusBuffKey();
  if (buffs) {
    for (const buff of buffs) {
      const stacks = Number((buff as any)?.stacks ?? 0);
      if (!Number.isFinite(stacks) || stacks <= 0) continue;

      const key = normalizeBuffKey(buff?.name);
      const isNamedCompletionBonus =
        key === completionBonusBuffKey ||
        key === 'completion_bonus' ||
        (key.includes('completion') && key.includes('bonus'));

      // 0.7.10 signature: the runtime's `Completion Bonus` buff grants
      // +10 perfectionBoost per stack (pre-0.7.10 it was +0.1 control per
      // stack). Match either so states captured before the patch still parse.
      const boostStat = (buff as any)?.stats?.perfectionBoost;
      const boostValue = Number(boostStat?.value ?? NaN);
      const boostScaling = String(boostStat?.scaling ?? '').toLowerCase();
      const controlStat = (buff as any)?.stats?.control;
      const controlValue = Number(controlStat?.value ?? NaN);
      const controlScaling = String(controlStat?.scaling ?? '').toLowerCase();
      const hasNoActionBlocks =
        !(buff as any)?.effects?.length &&
        !(buff as any)?.onFusion?.length &&
        !(buff as any)?.onRefine?.length &&
        !(buff as any)?.onStabilize?.length &&
        !(buff as any)?.onSupport?.length;
      const isPerfectionBoostStacksSignature =
        Number.isFinite(boostValue) &&
        Math.abs(boostValue - 10) < 1e-6 &&
        boostScaling === 'stacks' &&
        hasNoActionBlocks;
      const isLegacyControlStacksSignature =
        Number.isFinite(controlValue) &&
        Math.abs(controlValue - 0.1) < 1e-6 &&
        controlScaling === 'stacks' &&
        hasNoActionBlocks;

      if (
        isNamedCompletionBonus ||
        isPerfectionBoostStacksSignature ||
        isLegacyControlStacksSignature
      ) {
        const normalizedStacks = Math.max(0, Math.floor(stacks));
        stacksFromBuff =
          stacksFromBuff === undefined
            ? normalizedStacks
            : Math.max(stacksFromBuff, normalizedStacks);
      }
    }
  }

  if (stacksFromBuff !== undefined) {
    const mismatch =
      expectedFromProgress !== undefined &&
      stacksFromBuff !== expectedFromProgress;
    if (mismatch) {
      debugLog(
        `[CraftBuddy] Completion bonus mismatch (buff=${stacksFromBuff}, computed=${expectedFromProgress}), using buff value`,
      );
    }
    return { stacks: stacksFromBuff, source: 'buff', mismatch };
  }

  if (expectedFromProgress !== undefined) {
    return {
      stacks: expectedFromProgress,
      source: 'computed',
      mismatch: false,
    };
  }

  return { stacks: 0, source: 'none', mismatch: false };
}

export function getKnownCraftingTechniquesFromState(
  state: RootState | any,
): KnownCraftingTechnique[] | undefined {
  const knownTechniques = state?.player?.player?.craftingTechniques;
  return Array.isArray(knownTechniques)
    ? (knownTechniques as KnownCraftingTechnique[])
    : undefined;
}

/**
 * Convert game CraftingTechnique array to our skill definitions.
 */
export function convertGameTechniques(
  techniques: CraftingTechnique[] | undefined,
  knownTechniques?: KnownCraftingTechnique[],
): SkillDefinition[] {
  if (!techniques || techniques.length === 0) {
    console.warn('[CraftBuddy] No techniques provided');
    return [];
  }

  // Log full technique data for debugging
  debugLog(
    '[CraftBuddy] Raw techniques from game:',
    JSON.stringify(
      techniques.map((t) => ({
        name: t?.name,
        type: t?.type,
        effects: t?.effects?.map((e) => ({
          kind: e?.kind,
          amount: (e as any)?.amount,
        })),
      })),
      null,
      2,
    ),
  );

  const skills: SkillDefinition[] = [];
  const modApiTechniqueFromKnown = getModApiTechniqueFromKnownResolver();
  const knownTechniqueByName =
    buildKnownCraftingTechniqueNameMap(knownTechniques);

  for (const tech of techniques) {
    if (!tech) continue;

    let sourceTech = tech;
    if (modApiTechniqueFromKnown && knownTechniqueByName.size > 0) {
      try {
        const resolvedTechnique = resolveLiveCraftingTechnique({
          liveTechnique: tech,
          knownTechniqueByName,
          resolveTechniqueFromKnown: modApiTechniqueFromKnown,
        });
        if (resolvedTechnique.source === 'known') {
          sourceTech = resolvedTechnique.technique;
          integrationDiagnostics.usingModApiTechniqueFromKnown = true;
          integrationDiagnostics.techniqueFromKnownMatchCount++;
        } else {
          integrationDiagnostics.techniqueFromKnownFallbackCount++;
          debugLog(
            `[CraftBuddy] No known-technique name match for live technique "${tech.name}", using live payload`,
          );
        }
      } catch (error) {
        integrationDiagnostics.techniqueFromKnownFallbackCount++;
        integrationDiagnostics.techniqueFromKnownResolverFailureCount++;
        console.warn(
          '[CraftBuddy] ModAPI craftingTechniqueFromKnown resolver failed, using live technique:',
          error,
        );
      }
    }

    const qiCost = sourceTech.noQiCost ? 0 : sourceTech.poolCost || 0;
    const stabilityCost = sourceTech.stabilityCost || 0;
    const toxicityCost = sourceTech.toxicityCost || 0;
    const techType = sourceTech.type || 'support';
    const techName = sourceTech.name || 'Unknown';
    const cooldown = (() => {
      const staticCooldown = Number(sourceTech.cooldown || 0);
      if (Number.isFinite(staticCooldown) && staticCooldown > 0) {
        return staticCooldown;
      }
      const observedCooldown = Number(sourceTech.currentCooldown || 0);
      if (Number.isFinite(observedCooldown) && observedCooldown > 0) {
        return observedCooldown;
      }
      return 0;
    })();
    const preventsMaxStabilityDecay = sourceTech.noMaxStabilityLoss === true;
    const masteryData = extractMasteryData(sourceTech.mastery);
    // poolcost/stabilitycost/successchance masteries are already baked into
    // technique pool/stability/success values by game-side technique construction.
    // Keep only runtime-applied mastery kinds to avoid double counting in simulation.
    const masteryEntries = masteryData.masteryEntries.filter((entry) => {
      const kind = String((entry as any)?.kind || '').toLowerCase();
      if (
        kind === 'poolcost' ||
        kind === 'stabilitycost' ||
        kind === 'successchance'
      ) {
        return false;
      }
      // entity.techniques already has upgrade masteries baked into effects and
      // cooldown by craftingTechniqueFromKnown; strip them unconditionally so
      // simulation never double-applies upgrades even if known lookup fell back.
      if (kind === 'upgrade') {
        return false;
      }
      return true;
    });
    const mastery: SkillMastery = { ...masteryData.bonuses };
    delete mastery.poolCostReduction;
    delete mastery.stabilityCostReduction;
    delete mastery.successChanceBonus;

    let baseCompletionGain = 0;
    let basePerfectionGain = 0;
    let stabilityGain = 0;
    let maxStabilityChange = 0;
    let restoresMaxStabilityToFull = false;
    let toxicityCleanse = 0;
    let buffType = BuffType.NONE;
    let buffDuration = 0;
    let buffMultiplier = 1.0;
    // Track scaling stat for each effect type separately
    let completionScalingStat: string | undefined;
    let perfectionScalingStat: string | undefined;

    // Track stack-buff requirements/consumption (e.g., Pressure)
    let buffRequirement: { buffName: string; amount: number } | undefined;
    let buffCost:
      | { buffName: string; amount?: number; consumeAll?: boolean }
      | undefined;

    const effects = [...(sourceTech.effects || [])];
    for (const effect of effects) {
      if (!effect) continue;

      // Handle buff gating/consumption effects (game types are loosely typed; use best-effort parsing)
      const kind = String((effect as any).kind || '');
      if (
        /restore.*maxstability/i.test(kind) ||
        /maxstability.*restore/i.test(kind)
      ) {
        restoresMaxStabilityToFull = true;
      }
      if (/requirebuff/i.test(kind)) {
        const buff = (effect as any).buff;
        const rawName = (buff?.name || '').toLowerCase().trim();
        const buffName = rawName.replace(/\s+/g, '_');
        const amount =
          (effect as any).stacks?.value ?? (effect as any).amount?.value ?? 1;
        if (buffName) {
          buffRequirement = { buffName, amount };
        }
      }

      switch (effect.kind) {
        case 'completion':
          baseCompletionGain = effect.amount?.value || 0;
          completionScalingStat = effect.amount?.stat;
          break;
        case 'perfection':
          basePerfectionGain = effect.amount?.value || 0;
          perfectionScalingStat = effect.amount?.stat;
          break;
        case 'stability':
          stabilityGain = effect.amount?.value || 0;
          break;
        case 'maxStability':
          maxStabilityChange = effect.amount?.value || 0;
          break;
        case 'cleanseToxicity':
          toxicityCleanse = effect.amount?.value || 0;
          break;
        case 'createBuff':
          const buff = effect.buff;
          const buffName = (buff?.name || '').toLowerCase();

          if (
            buffName.includes('control') ||
            buffName.includes('inner focus')
          ) {
            buffType = BuffType.CONTROL;
            if (buff?.stats?.control?.value) {
              buffMultiplier = 1 + (buff.stats.control.value || 0.4);
            }
          } else if (
            buffName.includes('intensity') ||
            buffName.includes('inner fire')
          ) {
            buffType = BuffType.INTENSITY;
            if (buff?.stats?.intensity?.value) {
              buffMultiplier = 1 + (buff.stats.intensity.value || 0.4);
            }
          }
          buffDuration = effect.stacks?.value || 2;
          break;
      }
    }

    // Native top-level buff gates/costs (e.g., Focused Fusion consumes 1
    // Focus). These live on the technique itself, not in its effects list, so
    // the effect scan above never sees them. The game's own canUseAction gates
    // on `technique.buffCost` / `technique.buffRequirement`, so the optimizer
    // must see them too. Native fields are authoritative and win over anything
    // inferred from effects.
    const nativeBuffRequirement = (
      sourceTech as {
        buffRequirement?: { buff?: { name?: string }; amount?: number };
      }
    ).buffRequirement;
    if (nativeBuffRequirement?.buff?.name) {
      const buffName = nativeBuffRequirement.buff.name
        .toLowerCase()
        .trim()
        .replace(/\s+/g, '_');
      if (buffName) {
        buffRequirement = {
          buffName,
          amount: nativeBuffRequirement.amount ?? 1,
        };
      }
    }
    const nativeBuffCost = (
      sourceTech as {
        buffCost?: { buff?: { name?: string }; amount?: number };
      }
    ).buffCost;
    if (nativeBuffCost?.buff?.name) {
      const buffName = nativeBuffCost.buff.name
        .toLowerCase()
        .trim()
        .replace(/\s+/g, '_');
      if (buffName) {
        buffCost = { buffName, amount: nativeBuffCost.amount ?? 1 };
      }
    }

    // Some skills (e.g., Restoring Brilliance) fully restore max stability.
    // The effect shape for this can vary; use a name-based fallback if we didn't detect a dedicated effect kind.
    if (
      !restoresMaxStabilityToFull &&
      techName.toLowerCase().includes('restoring brilliance')
    ) {
      restoresMaxStabilityToFull = true;
    }

    // Only set scaling flags based on actual effect scaling stats, not just technique type
    // This fixes the bug where skills without perfection effects were showing predicted perfection gains
    const scalesWithIntensity = completionScalingStat === 'intensity';
    const scalesWithControl = perfectionScalingStat === 'control';
    // Live Disciplined Touch carries explicit perfection+completion effects and
    // runs through the generic ordered-effects engine. Only fall back to the
    // legacy formula when a synthetic/legacy technique has no native effects.
    const isDisciplinedTouch =
      effects.length === 0 && techName.toLowerCase().includes('disciplined');

    // Extract condition requirement (e.g., Harmonious skills require 'positive' or 'veryPositive')
    const conditionRequirement = sourceTech.conditionRequirement as
      | string
      | undefined;

    // Extract Qi restore from 'pool' effect (for skills like Siphon Qi)
    let qiRestore = 0;
    for (const effect of effects) {
      if (effect?.kind === 'pool' && effect.amount?.value) {
        qiRestore = effect.amount.value;
      }
    }

    // Extract icon from technique (game provides icon as string path)
    const icon = sourceTech.icon as string | undefined;

    // 0.7.6 renamed False Fusion to "Strive for Completion" via `displayName`
    // only; `name` is still `False Fusion`, so keys stay stable while the UI can
    // show what the player actually sees.
    const rawDisplayName = (sourceTech as { displayName?: unknown })
      .displayName;
    const displayName =
      typeof rawDisplayName === 'string' && rawDisplayName.trim().length > 0
        ? rawDisplayName
        : undefined;

    skills.push({
      name: techName,
      displayName: displayName !== techName ? displayName : undefined,
      key: techName.toLowerCase().replace(/\s+/g, '_'),
      qiCost,
      stabilityCost,
      successChance:
        typeof (sourceTech as any).successChance === 'number'
          ? normalizeChance((sourceTech as any).successChance)
          : undefined,
      baseCompletionGain,
      basePerfectionGain,
      stabilityGain,
      maxStabilityChange,
      buffType,
      buffDuration,
      buffMultiplier,
      type: techType,
      icon,
      nativeTechnique: sourceTech,
      scalesWithControl,
      scalesWithIntensity,
      isDisciplinedTouch,
      preventsMaxStabilityDecay,
      toxicityCost: toxicityCost > 0 ? toxicityCost : undefined,
      dropletCost: sourceTech.dropletCost ?? 0,
      noQiCost: sourceTech.noQiCost === true,
      toxicityCleanse: toxicityCleanse > 0 ? toxicityCleanse : undefined,
      cooldown: cooldown > 0 ? cooldown : undefined,
      firstActionOnly:
        (sourceTech as { firstActionOnly?: boolean }).firstActionOnly ===
          true || undefined,
      minStability:
        typeof (sourceTech as { minStability?: unknown }).minStability ===
        'number'
          ? (sourceTech as { minStability: number }).minStability
          : undefined,
      disableAtMaxStacks:
        (sourceTech as { disableAtMaxStacks?: boolean }).disableAtMaxStacks ===
          true || undefined,
      mastery: Object.keys(mastery).length > 0 ? mastery : undefined,
      masteryEntries: masteryEntries.length > 0 ? masteryEntries : undefined,
      conditionRequirement,
      buffRequirement,
      buffCost,
      restoresQi: qiRestore > 0,
      qiRestore: qiRestore > 0 ? qiRestore : undefined,
      restoresMaxStabilityToFull: restoresMaxStabilityToFull || undefined,
      effects: effects as any,
      grantedBuff: effects.find((e) => e?.kind === 'createBuff')?.buff as any,
    });
  }

  debugLog(`[CraftBuddy] Loaded ${skills.length} techniques from game`);
  return skills;
}

export interface InventoryItemLike {
  name: string;
  stacks: number;
}

export function convertGameItemsToActions(
  entity: CraftingEntity,
  inventoryItems: InventoryItemLike[] | undefined,
  /**
   * Items the native auto-use loadout will apply itself.
   *
   * Excluding them keeps the optimizer from planning a consumption the game is
   * already going to perform, which would double-spend the player's pills.
   */
  excludedItemNames: ReadonlySet<string> = new Set<string>(),
  recipeRealm?: string,
  resistance: number = 0,
): { itemActions: SkillDefinition[]; itemCounts: Map<string, number> } {
  const itemActions: SkillDefinition[] = [];
  const itemCounts = new Map<string, number>();
  const quickAccess = ((entity as any)?.craftingQuickAccess || []) as (
    | string
    | undefined
  )[];
  if (!quickAccess || quickAccess.length === 0) {
    return { itemActions, itemCounts };
  }

  const gameItems = (window as any)?.modAPI?.gameData?.items || {};
  const seen = new Set<string>();

  for (const name of quickAccess) {
    if (!name) continue;
    const normalizedName = String(name)
      .toLowerCase()
      .trim()
      .replace(/\s+/g, '_');
    if (!normalizedName || seen.has(normalizedName)) continue;
    seen.add(normalizedName);
    if (excludedItemNames.has(normalizedName)) continue;

    let stacks = 0;
    if (inventoryItems) {
      for (const entry of inventoryItems) {
        if (entry?.name === name) {
          stacks += Number(entry.stacks ?? 0) || 0;
        }
      }
    }
    if (!Number.isFinite(stacks) || stacks <= 0) continue;

    const gameItem = gameItems[name] as
      | CraftingPillItem
      | CraftingReagentItem
      | undefined;
    if (!gameItem) continue;
    if (gameItem.kind !== 'pill' && gameItem.kind !== 'reagent') continue;
    const rawMaximumRecipeRealm = (gameItem as { maximumRecipeRealm?: unknown })
      .maximumRecipeRealm;
    const maximumRecipeRealm =
      typeof rawMaximumRecipeRealm === 'string'
        ? rawMaximumRecipeRealm
        : undefined;
    if (
      gameItem.kind === 'reagent' &&
      recipeRealm !== undefined &&
      !isReagentAllowedForRecipeRealm(maximumRecipeRealm, recipeRealm)
    ) {
      continue;
    }

    const effects = Array.isArray((gameItem as any).effects)
      ? (gameItem as any).effects
      : [];
    if (effects.length === 0) continue;

    const effectiveTox = computeEffectivePillToxicity(
      Number((gameItem as any).toxicity || 0),
      (gameItem as { realm?: string }).realm,
      entity.realm as string | undefined,
      resistance,
    );

    itemCounts.set(normalizedName, Math.floor(stacks));
    itemActions.push({
      name: `Use ${name}`,
      key: `item_${normalizedName}`,
      actionKind: 'item',
      itemKind: gameItem.kind,
      itemName: normalizedName,
      consumesTurn: false,
      reagentOnlyAtStepZero: gameItem.kind === 'reagent',
      qiCost: 0,
      stabilityCost: 0,
      successChance: 1,
      baseCompletionGain: 0,
      basePerfectionGain: 0,
      stabilityGain: 0,
      maxStabilityChange: 0,
      buffType: BuffType.NONE,
      buffDuration: 0,
      buffMultiplier: 1,
      type: 'support',
      toxicityCost: effectiveTox > 0 ? effectiveTox : undefined,
      effects: effects as any,
      icon: (gameItem as any).icon as string | undefined,
    });
  }

  return { itemActions, itemCounts };
}
