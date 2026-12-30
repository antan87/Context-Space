import { describe, expect, it } from 'vitest';
import { chartValues } from './widget.js';
import { compileFormula, fieldExpression } from '../../../../src/shared/dashboard-formula.js';

describe('widget expressions', () => {
  it('evaluates a formula across different rows, respecting precedence and grouping', () => {
    const ratio = compileFormula('(total - failed) / total * 100');
    expect(ratio({ total: 80, failed: 20 })).toBe(75);
    expect(ratio({ total: 4, failed: 0 })).toBe(100);
    expect(compileFormula('-1 + 8 / 2 * .5')({})).toBe(1);
  });
  it('supports exact JSON keys without treating punctuation as code', () => {
    for (const name of ['request.count', 'errors/min', 'ms "mean"', '0', '∆', 'x\\y', 'two words', '__proto__']) {
      expect(compileFormula(fieldExpression(name))({ [name]: 3 })).toBe(3);
    }
  });
  it.each([
    '',
    'x(1)',
    'constructor',
    '__proto__',
    'globalThis.fetch()',
    'x = 2',
    '1;2',
    '(x',
    '5 / (x - 3)',
    '1'.repeat(501),
  ])('rejects %s', (code) => {
    expect(() => compileFormula(code)({ x: 3 })).toThrow();
  });
  it('refuses missing, non-numeric and non-finite fields without coercion', () => {
    const evaluate = compileFormula('x');
    for (const x of [undefined, '1', {}, Infinity, null]) expect(() => evaluate({ x })).toThrow();
    expect(() => compileFormula('x * 2')({ x: Number.MAX_VALUE })).toThrow();
  });
});

describe('widget data', () => {
  it('keeps the correct sample positions when a row has no denominator', () => {
    const draw = { kind: 'line', formula: 'hits / total' } as const;
    const { values, reason } = chartValues(draw, [
      { hits: 1, total: 2 },
      { hits: 0, total: 0 },
      { hits: 2, total: 2 },
    ]);
    expect(values).toEqual([0.5, null, 1]);
    expect(reason).toMatch(/zero/);
    expect(chartValues(draw, [{ hits: 0, total: 0 }]).error).toMatch(/zero/);
  });
  it('rejects references to columns outside the shape before contacting the service', () => {
    expect(() => compileFormula('requests * 2', ['hits'])).toThrow('requests');
  });
});
