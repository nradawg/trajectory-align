import { describe, expect, it } from 'vitest';
import { align, AlignError, stepDistance, type Step } from '../src/index.js';

const step = (name: string, args?: Record<string, unknown>): Step =>
  args === undefined ? { name } : { name, args };

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AlignError);
    return (error as AlignError).code;
  }
  return 'no error thrown';
}

describe('canonical argument encoding', () => {
  it('treats permuted top level keys as the same call, where JSON.stringify does not', () => {
    const expected = [step('search', { query: 'boots', limit: 10 })];
    const actual = [step('search', { limit: 10, query: 'boots' })];

    expect(JSON.stringify(expected[0])).not.toBe(JSON.stringify(actual[0]));

    const result = align(expected, actual, { order: 'free' });
    expect(result.score).toBe(1);
    expect(result.pairs[0]?.exact).toBe(true);
  });

  it('sorts keys at every level of a nested tree', () => {
    const expected = [step('put', { body: { b: 1, a: { d: 4, c: 3 } }, id: 'x' })];
    const actual = [step('put', { id: 'x', body: { a: { c: 3, d: 4 }, b: 1 } })];
    expect(align(expected, actual, { order: 'free' }).score).toBe(1);
  });

  it('normalises negative zero, which Object.is would split apart', () => {
    expect(stepDistance(step('f', { n: -0 }), step('f', { n: 0 }))).toBe(0);
  });

  it('keeps array order significant', () => {
    expect(stepDistance(step('f', { xs: [1, 2] }), step('f', { xs: [2, 1] }))).toBeNull();
  });

  it('treats an absent optional args object as an empty one', () => {
    expect(stepDistance(step('ping'), step('ping', {}))).toBe(0);
  });

  it('does not match steps with different names', () => {
    expect(stepDistance(step('a', { x: 1 }), step('b', { x: 1 }))).toBeNull();
  });

  it('rejects NaN rather than reporting the step as missing', () => {
    expect(codeOf(() => align([step('f', { n: Number.NaN })], [], { order: 'free' }))).toBe(
      'invalidArgument',
    );
  });

  it('names the path and the side in the NaN message', () => {
    try {
      align([], [step('f', { budget: { cap: Number.NaN } })], { order: 'free' });
      expect.unreachable();
    } catch (error) {
      const message = (error as AlignError).message;
      expect(message).toContain('args.budget.cap');
      expect(message).toContain('actual step 0');
    }
  });

  it('rejects Infinity', () => {
    expect(codeOf(() => align([step('f', { n: Number.POSITIVE_INFINITY })], [], { order: 'free' }))).toBe(
      'invalidArgument',
    );
  });

  it('rejects an explicit undefined, which serializes the same as an absent key', () => {
    expect(codeOf(() => align([step('f', { n: undefined })], [], { order: 'strict' }))).toBe(
      'invalidArgument',
    );
  });

  it('rejects a Date, which would collapse to whatever it exposes', () => {
    expect(codeOf(() => align([step('f', { at: new Date(0) })], [], { order: 'free' }))).toBe(
      'invalidArgument',
    );
  });

  it('rejects a Map', () => {
    expect(codeOf(() => align([step('f', { m: new Map() })], [], { order: 'free' }))).toBe(
      'invalidArgument',
    );
  });

  it('rejects a function argument', () => {
    expect(codeOf(() => align([step('f', { cb: () => 1 })], [], { order: 'free' }))).toBe(
      'invalidArgument',
    );
  });

  it('rejects a bigint', () => {
    expect(codeOf(() => align([step('f', { n: 1n })], [], { order: 'free' }))).toBe('invalidArgument');
  });

  it('rejects a symbol', () => {
    expect(codeOf(() => align([step('f', { s: Symbol('x') })], [], { order: 'free' }))).toBe(
      'invalidArgument',
    );
  });

  it('rejects a reference cycle instead of recursing forever', () => {
    const args: Record<string, unknown> = { name: 'loop' };
    args['self'] = args;
    expect(codeOf(() => align([step('f', args)], [], { order: 'free' }))).toBe('invalidArgument');
  });

  it('accepts a null argument value', () => {
    expect(stepDistance(step('f', { n: null }), step('f', { n: null }))).toBe(0);
  });

  it('does not confuse null with the string "null"', () => {
    expect(stepDistance(step('f', { n: null }), step('f', { n: 'null' }))).toBeNull();
  });

  it('does not confuse the number 1 with the string "1"', () => {
    expect(stepDistance(step('f', { n: 1 }), step('f', { n: '1' }))).toBeNull();
  });

  it('rejects a step with no name', () => {
    expect(codeOf(() => align([{ name: '' }], [], { order: 'free' }))).toBe('invalidStep');
  });

  it('rejects args that are an array rather than an object', () => {
    expect(
      codeOf(() => align([{ name: 'f', args: [1, 2] as unknown as Record<string, unknown> }], [], { order: 'free' })),
    ).toBe('invalidStep');
  });

  it('rejects a null entry in a trajectory', () => {
    expect(codeOf(() => align([null as unknown as Step], [], { order: 'free' }))).toBe('invalidStep');
  });

  it('rejects a trajectory that is not an array', () => {
    expect(
      codeOf(() => align('nope' as unknown as Step[], [], { order: 'free' })),
    ).toBe('invalidStep');
  });
});
