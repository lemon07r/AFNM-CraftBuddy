/**
 * CraftBuddy - ModAPI provider resolution.
 *
 * Locates the optional helpers the ModAPI exposes (next-condition
 * resolver, completion-bonus buff name, technique-from-known resolver) and
 * records in `craftSession` which of them the current runtime
 * actually offered. Every lookup is defensive: a missing helper is normal and
 * simply means CraftBuddy falls back to its own model.
 *
 * `normalizeBuffKey` lives here because the ModAPI-supplied buff name has to be
 * canonicalised the same way the extraction seam canonicalises craft buffs.
 *
 * Extracted verbatim from `src/modContent/index.ts` during the 6.0.0 split.
 */

import type { CraftingTechnique, KnownCraftingTechnique } from 'afnm-types';
import { DEFAULT_CRIT_CONVERSION, type CritConversion } from '../optimizer';
import { integrationDiagnostics } from './craftSession';

export function normalizeBuffKey(name: string | undefined): string {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '_');
}

export function getPathValue(root: any, path: string[]): any {
  let current = root;
  for (const segment of path) {
    if (!current || typeof current !== 'object') {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

export function findFirstFunction(
  root: any,
  paths: string[][],
): ((...args: any[]) => any) | undefined {
  for (const path of paths) {
    const candidate = getPathValue(root, path);
    if (typeof candidate === 'function') {
      return candidate as (...args: any[]) => any;
    }
  }
  return undefined;
}

export function getModApiNextConditionResolver():
  | ((progress: any, entity?: any) => any)
  | undefined {
  const modApi = (window as any)?.modAPI;
  return findFirstFunction(modApi, [
    ['utils', 'getNextCondition'],
    ['store', 'turnHandling', 'getNextCondition'],
    ['Store', 'turnHandling', 'getNextCondition'],
    ['crafting', 'getNextCondition'],
    ['getNextCondition'],
  ]) as ((progress: any, entity?: any) => any) | undefined;
}

export function getModApiCompletionBonusBuffKey(): string | undefined {
  const rawName = window.modAPI?.utils?.completionBonusBuffName;
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    return undefined;
  }

  integrationDiagnostics.usingModApiCompletionBonusBuffName = true;
  return normalizeBuffKey(rawName);
}

export function getModApiTechniqueFromKnownResolver():
  | ((known: KnownCraftingTechnique | undefined) => CraftingTechnique)
  | undefined {
  const resolver = window.modAPI?.utils?.craftingTechniqueFromKnown;
  if (typeof resolver !== 'function') {
    return undefined;
  }
  return resolver.bind(window.modAPI.utils) as (
    known: KnownCraftingTechnique | undefined,
  ) => CraftingTechnique;
}

let critConversionSource: unknown;
let resolvedCritConversion: Readonly<CritConversion> = DEFAULT_CRIT_CONVERSION;

/**
 * Read the excess-crit conversion rates from the game's public crit helper.
 *
 * The helper rolls, so only guaranteed crits are probed: Crit Chance at
 * or above 100% always crits, and dividing by `critCount` removes the Overcrit
 * chain. Each helper is probed once; an unusable answer falls back to the
 * 0.7.27 rates.
 */
export function getModApiCritConversion(): Readonly<CritConversion> {
  const helper = (
    window.modAPI?.utils as { calculateCraftingOvercrit?: unknown } | undefined
  )?.calculateCraftingOvercrit;
  if (helper === critConversionSource) return resolvedCritConversion;
  critConversionSource = helper;
  resolvedCritConversion = DEFAULT_CRIT_CONVERSION;
  integrationDiagnostics.usingModApiOvercritHelper = false;
  if (typeof helper !== 'function') return resolvedCritConversion;

  const perCritMultiplier = (critChance: number, overcrit: number): number => {
    const result = helper(critChance, 200, overcrit, 0, 0) as
      | { multiplier?: unknown; critCount?: unknown }
      | undefined;
    return (Number(result?.multiplier) / Number(result?.critCount)) * 100;
  };
  const rate = (value: number): number => Math.round(value * 1e6) / 1e6;
  try {
    const conversion = {
      perExcessChance: rate((perCritMultiplier(200, 0) - 200) / 100),
      perExcessOvercrit: rate((perCritMultiplier(100, 190) - 200) / 100),
    };
    if (
      Object.values(conversion).every(
        (value) => Number.isFinite(value) && value >= 0,
      )
    ) {
      resolvedCritConversion = conversion;
      integrationDiagnostics.usingModApiOvercritHelper = true;
    }
  } catch (error) {
    console.warn('[CraftBuddy] ModAPI crit helper probe failed:', error);
  }
  return resolvedCritConversion;
}
