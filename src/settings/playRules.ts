/** Persistent skill limits and buff upkeep, stored with the other settings. */
import {
  getGrantedBuffs,
  techniqueDisplayName,
  type OptimizerConfig,
  type SkillDefinition,
} from '../optimizer';

export type SkillRuleKind = 'opener' | 'never';

/** The label is kept so a rule stays readable while its skill is unequipped. */
export interface SkillRule {
  key: string;
  label: string;
  rule: SkillRuleKind;
}

export interface KeptBuff {
  key: string;
  label: string;
}

/** What the current loadout lets the player write rules about. */
export interface PlayRuleCatalog {
  skills: ReadonlyArray<{ key: string; label: string; grantsBuff: boolean }>;
  buffs: ReadonlyArray<KeptBuff>;
}

const MAX_STORED_RULES = 200;

function normalizeEntries<T extends { key: string; label: string }>(
  value: unknown,
  read: (entry: Record<string, unknown>, base: KeptBuff) => T | null,
): T[] {
  if (!Array.isArray(value)) return [];
  const entries = new Map<string, T>();
  for (const raw of value.slice(0, MAX_STORED_RULES)) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.key !== 'string' || entry.key.length === 0) continue;
    const label = typeof entry.label === 'string' ? entry.label : entry.key;
    const parsed = read(entry, { key: entry.key, label });
    if (parsed) entries.set(parsed.key, parsed);
  }
  return Array.from(entries.values());
}

export function normalizeSkillRules(value: unknown): SkillRule[] {
  return normalizeEntries(value, ({ rule }, base) =>
    rule === 'opener' || rule === 'never' ? { ...base, rule } : null,
  );
}

export function normalizeKeptBuffs(value: unknown): KeptBuff[] {
  return normalizeEntries(value, (_entry, base) => base);
}

export function buildPlayRuleCatalog(
  skills: readonly SkillDefinition[],
): PlayRuleCatalog {
  const buffs = new Map<string, string>();
  const listed = skills.map((skill) => {
    const granted = getGrantedBuffs(skill);
    for (const { key, label } of granted) buffs.set(key, label);
    return {
      key: skill.key,
      label: techniqueDisplayName(skill),
      grantsBuff: granted.length > 0,
    };
  });
  return {
    skills: listed,
    buffs: Array.from(buffs, ([key, label]) => ({ key, label })),
  };
}

/** Changes exactly when a rule that can steer the search changes. */
export function playRulesSignature(settings: {
  skillRules: readonly SkillRule[];
  keptBuffs: readonly KeptBuff[];
}): string {
  return JSON.stringify([
    settings.skillRules.map(({ key, rule }) => `${rule}:${key}`).sort(),
    settings.keptBuffs.map(({ key }) => key).sort(),
  ]);
}

/** Remove excluded skills and attach the remaining rules to the config. */
export function applyPlayRules(
  config: OptimizerConfig,
  settings: {
    skillRules: readonly SkillRule[];
    keptBuffs: readonly KeptBuff[];
  },
): OptimizerConfig {
  if (settings.skillRules.length === 0 && settings.keptBuffs.length === 0)
    return config;
  const rules = new Map(
    settings.skillRules.map(({ key, rule }) => [key, rule]),
  );
  const isExcluded = (skill: SkillDefinition): boolean =>
    rules.get(skill.key) === 'never';
  return {
    ...config,
    skills: config.skills.filter((skill) => !isExcluded(skill)),
    playRules: {
      excluded: config.skills.filter(isExcluded),
      openerKeys: config.skills
        .filter((skill) => rules.get(skill.key) === 'opener')
        .map((skill) => skill.key),
      upkeepBuffKeys: settings.keptBuffs.map(({ key }) => key),
    },
  };
}
