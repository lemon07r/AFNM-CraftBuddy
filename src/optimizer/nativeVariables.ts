import type { HarmonyData, HarmonyType } from './gameTypes';
import { getHarmonyDefinition } from './harmonyRegistry';
import type { TrackedBuff } from './state';
import { normalizeIdentifier } from './nameNormalization';

const DERIVED_NATIVE_VARIABLE_KEYS = new Set([
  'pool',
  'maxpool',
  'completion',
  'perfection',
  'stability',
  'maxstability',
  'stabilitypenalty',
  'toxicity',
  'maxtoxicity',
  'poolcostflat',
  'poolcostpercentage',
  'stabilitycostpercentage',
  'consumedpills',
  'consumedpillsthisturn',
  'pillsperround',
  'step',
  'maxcompletion',
  'maxperfection',
  'completionpercentage',
  'perfectionpercentage',
  'heat',
]);

function normalizeNativeVariableKey(key: string | undefined): string {
  return normalizeIdentifier(key);
}

const CONDITION_LABELS: Readonly<Record<string, string>> = {
  neutral: 'Balanced',
  positive: 'Harmonious',
  negative: 'Resistant',
  veryPositive: 'Brilliant',
  veryNegative: 'Corrupted',
};

const craftContextVariablesCache = new Map<
  string,
  Readonly<Record<string, number>>
>();

/** The runtime's `flag()` identifier sanitizer (case-preserving). */
export function sanitizeRuntimeVariableName(name: string): string {
  return name.replace(/[^\w]/gi, '_');
}

/**
 * Inject active buff and buff-group variables matching AFNM's
 * `injectCraftingBuffVariables`:
 * - case-preserving `variables[buff.name]` and `variables[flag(buff.name)]`
 * - case-preserving `variables[flag(buff.buffType)]` and `unique_<flag(buff.buffType)>`
 * - lowercase normalized aliases for synthetic test compatibility
 */
export function injectBuffScalingVariables(
  buffs: ReadonlyMap<string, TrackedBuff> | undefined,
  variables: Record<string, number>,
): void {
  if (!buffs || buffs.size === 0) {
    return;
  }

  const buffTypeCounts = new Map<string, number>();
  const buffTypeUnique = new Map<string, Set<string>>();

  buffs.forEach((tracked, buffKey) => {
    if (!Number.isFinite(tracked.stacks) || tracked.stacks <= 0) {
      return;
    }

    const rawName = String(
      tracked.definition?.name || tracked.name || '',
    ).trim();
    if (rawName) {
      variables[rawName] = tracked.stacks;
      const flagged = sanitizeRuntimeVariableName(rawName);
      if (flagged) {
        variables[flagged] = tracked.stacks;
      }
    }

    if (!(buffKey in variables)) {
      variables[buffKey] = tracked.stacks;
    }

    const normalizedName = normalizeNativeVariableKey(rawName || buffKey);
    if (normalizedName && !(normalizedName in variables)) {
      variables[normalizedName] = tracked.stacks;
    }

    const buffType = tracked.buffType ?? tracked.definition?.buffType;
    if (typeof buffType === 'string' && buffType.trim()) {
      const flaggedType = sanitizeRuntimeVariableName(buffType.trim());
      if (flaggedType) {
        buffTypeCounts.set(
          flaggedType,
          (buffTypeCounts.get(flaggedType) ?? 0) + tracked.stacks,
        );
        let uniqueSet = buffTypeUnique.get(flaggedType);
        if (!uniqueSet) {
          uniqueSet = new Set();
          buffTypeUnique.set(flaggedType, uniqueSet);
        }
        uniqueSet.add(rawName || buffKey);
      }
    }
  });

  buffTypeCounts.forEach((totalStacks, flaggedType) => {
    variables[flaggedType] = totalStacks;
    const uniqueKey = `unique_${flaggedType}`;
    const uniqueCount = buffTypeUnique.get(flaggedType)?.size ?? 0;
    variables[uniqueKey] = uniqueCount;

    const lowerType = normalizeNativeVariableKey(flaggedType);
    if (lowerType && !(lowerType in variables)) {
      variables[lowerType] = totalStacks;
    }
    const lowerUnique = `unique_${lowerType}`;
    if (lowerType && !(lowerUnique in variables)) {
      variables[lowerUnique] = uniqueCount;
    }
  });
}

/**
 * Zero out buff and buff-group variable keys for buffs present in `buffs`
 * before re-injecting the live buff map (so consumed/expired buffs don't retain
 * stale pre-action counts).
 */
export function clearBuffScalingVariables(
  buffs: ReadonlyMap<string, TrackedBuff> | undefined,
  variables: Record<string, number>,
): void {
  if (!buffs || buffs.size === 0) {
    return;
  }
  buffs.forEach((tracked, buffKey) => {
    const rawName = String(
      tracked.definition?.name || tracked.name || '',
    ).trim();
    if (rawName) {
      delete variables[rawName];
      const flagged = sanitizeRuntimeVariableName(rawName);
      if (flagged) delete variables[flagged];
    }
    delete variables[buffKey];
    const normalizedName = normalizeNativeVariableKey(rawName || buffKey);
    if (normalizedName) delete variables[normalizedName];

    const buffType = tracked.buffType ?? tracked.definition?.buffType;
    if (typeof buffType === 'string' && buffType.trim()) {
      const flaggedType = sanitizeRuntimeVariableName(buffType.trim());
      if (flaggedType) {
        delete variables[flaggedType];
        delete variables[`unique_${flaggedType}`];
        const lowerType = normalizeNativeVariableKey(flaggedType);
        if (lowerType) {
          delete variables[lowerType];
          delete variables[`unique_${lowerType}`];
        }
      }
    }
  });
}

/**
 * Flag variables the runtime adds to every crafting variable frame
 * (getVariablesFromCraftingEntity): `Condition: Harmonious` becomes
 * `Condition__Harmonious = 1` and harmony `forge` (display name Forge Works)
 * becomes `Harmony__Forge_Works = 1`.
 * Game data reads them in condition expressions, e.g. Lanternheart Flame's
 * refine gate on `Condition__Harmonious` (0.7.21). The condition is the one in
 * force while the action resolves, so it is supplied per transition rather
 * than kept in the live native-variable seed.
 */
export function buildCraftContextVariables(
  condition: string | undefined,
  harmonyType: HarmonyType | undefined,
  recipeConditionName?: string,
): Readonly<Record<string, number>> {
  const label = CONDITION_LABELS[condition ?? 'neutral'] ?? 'Balanced';
  const cacheKey = `${label}|${harmonyType ?? ''}|${recipeConditionName ?? ''}`;
  const cached = craftContextVariablesCache.get(cacheKey);
  if (cached) return cached;
  const variables: Record<string, number> = {
    [sanitizeRuntimeVariableName(`Condition: ${label}`)]: 1,
  };
  if (harmonyType) {
    const harmonyName = getHarmonyDefinition(harmonyType)?.name ?? harmonyType;
    variables[sanitizeRuntimeVariableName(`Harmony: ${harmonyName}`)] = 1;
  }
  if (recipeConditionName) {
    variables[
      sanitizeRuntimeVariableName(`Recipe Condition: ${recipeConditionName}`)
    ] = 1;
  }
  const frozen = Object.freeze(variables);
  craftContextVariablesCache.set(cacheKey, frozen);
  return frozen;
}

function clampForgeHeat(value: number): number {
  return Math.max(0, Math.min(10, Math.floor(value)));
}

function collectBuffVariableAliases(
  buffs: Map<string, TrackedBuff> | undefined,
): Set<string> {
  const aliases = new Set<string>();
  if (!buffs) {
    return aliases;
  }

  buffs.forEach((tracked, key) => {
    const normalizedKey = normalizeNativeVariableKey(key);
    if (normalizedKey) {
      aliases.add(normalizedKey);
    }
    const normalizedName = normalizeNativeVariableKey(tracked.name || key);
    if (normalizedName) {
      aliases.add(normalizedName);
    }
  });

  return aliases;
}

function collectHarmonyVariableAliases(
  harmonyData: HarmonyData | undefined,
): Set<string> {
  const aliases = new Set<string>();

  const forgeHeat = harmonyData?.forgeWorks?.heat;
  if (typeof forgeHeat === 'number' && Number.isFinite(forgeHeat)) {
    aliases.add('Heat');
    aliases.add('heat');
  }

  const additionalData = harmonyData?.additionalData;
  if (!additionalData) {
    return aliases;
  }

  for (const [key, value] of Object.entries(additionalData)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      continue;
    }

    aliases.add(key);
    const normalizedKey = normalizeNativeVariableKey(key);
    if (normalizedKey) {
      aliases.add(normalizedKey);
    }
  }

  return aliases;
}

export function collectDerivedNativeVariableAliases(params: {
  buffs?: Map<string, TrackedBuff>;
  harmonyData?: HarmonyData;
}): Set<string> {
  const aliases = new Set<string>();

  params.buffs?.forEach((tracked, buffKey) => {
    if (buffKey) {
      aliases.add(buffKey);
    }

    const normalizedKey = normalizeNativeVariableKey(buffKey);
    if (normalizedKey) {
      aliases.add(normalizedKey);
    }

    const rawName = String(tracked.name || '').trim();
    if (rawName) {
      aliases.add(rawName);
    }

    const normalizedName = normalizeNativeVariableKey(tracked.name || buffKey);
    if (normalizedName) {
      aliases.add(normalizedName);
    }
  });

  collectHarmonyVariableAliases(params.harmonyData).forEach((alias) => {
    aliases.add(alias);
  });

  return aliases;
}

export function buildCanonicalNativeVariables(params: {
  nativeVariables?: Record<string, number>;
  buffs?: Map<string, TrackedBuff>;
  harmonyData?: HarmonyData;
}): Record<string, number> | undefined {
  const { nativeVariables, buffs, harmonyData } = params;
  if (!nativeVariables) {
    return undefined;
  }

  const buffAliases = collectBuffVariableAliases(buffs);
  const harmonyAliases = collectHarmonyVariableAliases(harmonyData);
  const canonical: Record<string, number> = {};

  for (const [key, value] of Object.entries(nativeVariables)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      continue;
    }

    const normalizedKey = normalizeNativeVariableKey(key);
    if (!normalizedKey) {
      continue;
    }
    if (DERIVED_NATIVE_VARIABLE_KEYS.has(normalizedKey)) {
      continue;
    }
    if (buffAliases.has(normalizedKey)) {
      continue;
    }
    if (harmonyAliases.has(key) || harmonyAliases.has(normalizedKey)) {
      continue;
    }

    canonical[key] = value;
  }

  return Object.keys(canonical).length > 0 ? canonical : undefined;
}

export function applyDerivedNativeVariableAliases(
  variables: Record<string, number>,
  params: {
    buffs?: Map<string, TrackedBuff>;
    harmonyData?: HarmonyData;
  },
): void {
  const { buffs, harmonyData } = params;

  injectBuffScalingVariables(buffs, variables);

  const forgeHeat = harmonyData?.forgeWorks?.heat;
  if (typeof forgeHeat === 'number' && Number.isFinite(forgeHeat)) {
    const heat = clampForgeHeat(forgeHeat);
    variables.Heat = heat;
    variables.heat = heat;
  }

  const cadenceChain = harmonyData?.captivatingCadence?.chain;
  if (typeof cadenceChain === 'number' && Number.isFinite(cadenceChain)) {
    if (!('cadence' in variables)) variables.cadence = cadenceChain;
    if (!('Cadence' in variables)) variables.Cadence = cadenceChain;
  }

  const additionalData = harmonyData?.additionalData;
  if (!additionalData) {
    return;
  }

  for (const [key, value] of Object.entries(additionalData)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      continue;
    }
    if (!(key in variables)) {
      variables[key] = value;
    }
    const normalizedKey = normalizeNativeVariableKey(key);
    if (normalizedKey && !(normalizedKey in variables)) {
      variables[normalizedKey] = value;
    }
  }
}
