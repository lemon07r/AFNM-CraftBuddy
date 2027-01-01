const RESOURCE_IN_EXPRESSION = /\b(pool|stability)\b/;

/**
 * Whether any effect in these definitions depends on current Qi or Stability,
 * through a percentage condition or an expression. Vessel Pressure, for one,
 * raises Stability costs while Qi is high.
 */
export function hasResourceCondition(
  value: unknown,
  seen = new Set<unknown>(),
): boolean {
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  const { kind, percentage, eqn } = value as Record<string, unknown>;
  if (
    (percentage !== undefined && (kind === 'pool' || kind === 'stability')) ||
    (typeof eqn === 'string' && RESOURCE_IN_EXPRESSION.test(eqn))
  )
    return true;
  return Object.values(value).some((child) =>
    hasResourceCondition(child, seen),
  );
}
