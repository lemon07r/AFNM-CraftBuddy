import { Box, Typography } from '@mui/material';
import type { CraftBuddySettings } from '../settings';
import type { PlayRuleCatalog, SkillRuleKind } from '../settings/playRules';
import { Disclosure, DisclosureGroup } from './components';
import { ChoiceGroup } from './components/ChoiceGroup';
import { colors } from './theme';

type RulePatch = Partial<Pick<CraftBuddySettings, 'skillRules' | 'keptBuffs'>>;

/** Loadout entries first, then stored ones whose skill is not equipped. */
function withStored<T extends { key: string }, S extends { key: string }>(
  current: readonly T[],
  stored: readonly S[],
  toEntry: (entry: S) => T,
): T[] {
  const known = new Set(current.map(({ key }) => key));
  return [
    ...current,
    ...stored.filter(({ key }) => !known.has(key)).map(toEntry),
  ];
}

export function PlayRulesSection({
  settings,
  catalog,
  onChange,
}: {
  settings: CraftBuddySettings;
  catalog?: PlayRuleCatalog;
  onChange: (patch: RulePatch) => void;
}) {
  const { skillRules, keptBuffs } = settings;
  const skills = withStored(catalog?.skills ?? [], skillRules, (rule) => ({
    key: rule.key,
    label: rule.label,
    grantsBuff: rule.rule === 'opener',
  }));
  const buffs = withStored(catalog?.buffs ?? [], keptBuffs, (buff) => buff);
  const ruleOf = (key: string): string =>
    skillRules.find((rule) => rule.key === key)?.rule ?? 'free';

  const setRule = (key: string, label: string, value: string): void => {
    const others = skillRules.filter((rule) => rule.key !== key);
    onChange({
      skillRules:
        value === 'free'
          ? others
          : [...others, { key, label, rule: value as SkillRuleKind }],
    });
  };
  const setKept = (key: string, label: string, kept: boolean): void => {
    const others = keptBuffs.filter((buff) => buff.key !== key);
    onChange({ keptBuffs: kept ? [...others, { key, label }] : others });
  };

  if (skills.length === 0 && buffs.length === 0)
    return (
      <Typography variant="body2" sx={{ color: colors.textMuted }}>
        Open these settings during a craft to choose from your equipped skills.
      </Typography>
    );

  return (
    <DisclosureGroup>
      <Disclosure
        title="Skill limits"
        meta={skillRules.length > 0 ? `${skillRules.length} set` : 'None'}
      >
        <Typography variant="body2" sx={{ color: colors.textMuted, mb: 1 }}>
          Never keeps a skill out of every plan. Opener only blocks a recast
          while everything the skill grants is still active.
        </Typography>
        {skills.map(({ key, label, grantsBuff }) => (
          <ChoiceGroup
            key={key}
            variant="pills"
            label={label}
            value={ruleOf(key)}
            options={[
              { id: 'free', label: 'Any time' },
              ...(grantsBuff ? [{ id: 'opener', label: 'Opener only' }] : []),
              { id: 'never', label: 'Never' },
            ]}
            onChange={(value) => setRule(key, label, value)}
          />
        ))}
      </Disclosure>
      <Disclosure
        title="Buffs to keep active"
        meta={keptBuffs.length > 0 ? `${keptBuffs.length} set` : 'None'}
      >
        <Typography variant="body2" sx={{ color: colors.textMuted, mb: 1 }}>
          Plans refresh these buffs before they lapse, unless that would cost
          the craft its result.
        </Typography>
        <Box>
          {buffs.map(({ key, label }) => (
            <ChoiceGroup
              key={key}
              variant="pills"
              label={label}
              value={
                keptBuffs.some((buff) => buff.key === key) ? 'keep' : 'auto'
              }
              options={[
                { id: 'auto', label: 'Auto' },
                { id: 'keep', label: 'Keep active' },
              ]}
              onChange={(value) => setKept(key, label, value === 'keep')}
            />
          ))}
        </Box>
      </Disclosure>
    </DisclosureGroup>
  );
}
