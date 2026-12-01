import { convertGameTechniques } from '../../modContent/craftStateExtraction';
import type { OptimizerReplaySnapshot } from '../../modContent/replaySnapshot';
import type { SkillDefinition } from '../../optimizer/skills';

/** Use the capture's native payload when the captured extraction was the bug. */
export function reextractReplayTechniques(
  snapshot: OptimizerReplaySnapshot,
): SkillDefinition[] {
  const { skills } = snapshot.input.config;
  if (!Array.isArray(skills)) throw new Error('Replay is missing its roster');
  const nativeTechniques = skills.map((skill: unknown) => {
    if (!skill || typeof skill !== 'object') {
      throw new Error('Replay contains an invalid technique');
    }
    return 'nativeTechnique' in skill
      ? (skill.nativeTechnique ?? skill)
      : skill;
  }) as NonNullable<Parameters<typeof convertGameTechniques>[0]>;
  if (typeof window !== 'undefined')
    return convertGameTechniques(nativeTechniques);

  // The runtime adapter probes ModAPI on window. Offline replays intentionally
  // have no ModAPI, and extract from the saved payload instead.
  const windowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'window',
  );
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {},
  });
  try {
    return convertGameTechniques(nativeTechniques);
  } finally {
    if (windowDescriptor)
      Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}
