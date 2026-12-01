/**
 * Unit tests for game type helpers.
 */

import { evalExpression, ScalingVariables } from '../optimizer/gameTypes';

const testVariables: ScalingVariables = {
  control: 10,
  intensity: 12,
  critchance: 25,
  critmultiplier: 150,
  overcrit: 0,
  overcritCapBonus: 0,
  refinementCritChance: 0,
  pool: 80,
  maxpool: 100,
  toxicity: 20,
  maxtoxicity: 100,
  resistance: 0,
  itemEffectiveness: 0,
  pillsPerRound: 1,
  poolCostFlat: 0,
  poolCostPercentage: 100,
  stabilityCostPercentage: 100,
  successChanceBonus: 0,
  stacks: 0,
  completionBoost: 0,
  perfectionBoost: 0,
  stabilityBoost: 0,
  qiBoost: 0,
};

describe('evalExpression', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('follows mathjs precedence for powers and unary signs', () => {
    expect(evalExpression('-2^2', testVariables)).toBe(-4);
    expect(evalExpression('3 - 2^2', testVariables)).toBe(-1);
    expect(evalExpression('max(1, -x^2)', { ...testVariables, x: 3 })).toBe(1);
    expect(evalExpression('2^-1', testVariables)).toBe(0.5);
    expect(evalExpression('2^3^2', testVariables)).toBe(512);
  });

  it('should reject blocked control-flow keywords', () => {
    const result = evalExpression('while(true){}', testVariables);
    expect(result).toBe(0);
  });

  it('should reject this keyword to prevent global object access', () => {
    const result = evalExpression('this.parseInt(123)', testVariables);
    expect(result).toBe(0);
  });

  it('should reject super keyword', () => {
    const result = evalExpression('super', testVariables);
    expect(result).toBe(0);
  });

  it('should reject assignment expressions', () => {
    const result = evalExpression('pool = 1', testVariables);
    expect(result).toBe(0);
  });

  it('should reject overlong expressions', () => {
    const longExpression = '1'.repeat(1025);
    const result = evalExpression(longExpression, testVariables);
    expect(result).toBe(0);
  });
});
