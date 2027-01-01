/**
 * Player-chosen limits on planning: skills to leave alone, skills to use only
 * as an opener, and buffs to keep active.
 *
 * Excluded skills never reach `config.skills`, so every search path obeys them
 * without a check of its own. They travel here only so a dead end can name the
 * rule behind it.
 */
import type { CraftingState } from './state';
import {
  applySkill,
  canApplySkill,
  getAvailableSkills,
  getConditionEffectsForConfig,
  getGrantedBuffs,
  techniqueDisplayName,
  type OptimizerConfig,
  type SkillDefinition,
} from './skills';
import type { CraftingConditionType, SearchResult } from './search/types';

export interface PlayRules {
  excluded: SkillDefinition[];
  /** Skill keys that may not be recast while everything they grant is active. */
  openerKeys: string[];
  /** Buff keys the search tries to keep active. */
  upkeepBuffKeys: string[];
}

export interface PlayRuleNotice {
  /**
   * `blocked`: the rules leave no useful move, so automation must pause.
   * `upkeepUnavailable`: no allowed move can keep the buff active right now.
   * `upkeepLapsing`: a move could, but the plan found a better use of the turn.
   */
  kind: 'blocked' | 'upkeepUnavailable' | 'upkeepLapsing';
  labels: string[];
}

export function isBuffActive(state: CraftingState, key: string): boolean {
  return state.getBuffStacks(key) > 0;
}

/** How many kept buffs each move drops while a sibling move would hold them. */
export function countUpkeepMisses(
  nextStates: readonly CraftingState[],
  upkeepBuffKeys: readonly string[],
): number[] {
  const misses = nextStates.map(() => 0);
  for (const key of upkeepBuffKeys) {
    const active = nextStates.map((state) => isBuffActive(state, key));
    if (!active.includes(true)) continue;
    active.forEach((held, index) => {
      if (!held) misses[index]++;
    });
  }
  return misses;
}

function isIdleMove(
  skill: SkillDefinition,
  before: CraftingState,
  next: CraftingState | null,
): boolean {
  return (
    skill.actionKind !== 'item' &&
    !skill.effects?.length &&
    !skill.restoresQi &&
    getGrantedBuffs(skill).length === 0 &&
    !!next &&
    next.completion <= before.completion &&
    next.perfection <= before.perfection &&
    next.stability <= before.stability &&
    next.qi <= before.qi
  );
}

/** Describe where the player's rules cost something on this exact turn. */
export function explainPlayRules(
  state: CraftingState,
  config: OptimizerConfig,
  condition: CraftingConditionType | undefined,
  result: SearchResult,
): PlayRuleNotice[] {
  const rules = config.playRules;
  if (!rules || result.status === 'autoResolved') return [];
  const notices: PlayRuleNotice[] = [];
  const effects = getConditionEffectsForConfig(config, condition);
  const recommended = result.recommendation?.skill;
  const after = (skill: SkillDefinition): CraftingState | null =>
    applySkill(state, skill, config, effects, undefined, condition);
  const next = recommended ? after(recommended) : null;

  if (!recommended || isIdleMove(recommended, state, next)) {
    const allowed = new Set(
      getAvailableSkills(state, config, condition).map((skill) => skill.key),
    );
    const held = [
      ...rules.excluded,
      ...config.skills.filter(
        (skill) =>
          rules.openerKeys.includes(skill.key) && !allowed.has(skill.key),
      ),
    ].filter((skill) =>
      canApplySkill(
        state,
        skill,
        config.minStability,
        config.maxToxicity || 0,
        condition,
        effects,
        config.pillsPerRound || 1,
        config,
      ),
    );
    if (held.length > 0)
      notices.push({ kind: 'blocked', labels: held.map(techniqueDisplayName) });
  }

  if (!recommended) return notices;
  if (!next || result.recommendation?.endsCraft) return notices;
  const lapsed = rules.upkeepBuffKeys.filter((key) => !isBuffActive(next, key));
  if (lapsed.length === 0) return notices;
  const reachable = getAvailableSkills(state, config, condition)
    .map(after)
    .filter((candidate): candidate is CraftingState => candidate !== null);
  const labels = buffLabels(state, [...config.skills, ...rules.excluded]);
  for (const kind of ['upkeepUnavailable', 'upkeepLapsing'] as const) {
    const keys = lapsed.filter(
      (key) =>
        reachable.some((candidate) => isBuffActive(candidate, key)) ===
        (kind === 'upkeepLapsing'),
    );
    if (keys.length > 0)
      notices.push({ kind, labels: keys.map((key) => labels.get(key) ?? key) });
  }
  return notices;
}

function buffLabels(
  state: CraftingState,
  skills: readonly SkillDefinition[],
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const skill of skills)
    for (const { key, label } of getGrantedBuffs(skill)) labels.set(key, label);
  state.buffs.forEach((buff, key) => labels.set(key, buff.name));
  return labels;
}
