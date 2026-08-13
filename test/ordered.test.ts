import { describe, expect, it } from 'vitest';
import { align, AlignError, type EditOp, type Step, type ToleranceRule } from '../src/index.js';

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

const ops = (script: EditOp[] | null): string[] => (script ?? []).map((op) => op.op);

describe('order strict', () => {
  it('matches an identical sequence with no gaps', () => {
    const trace = [step('a'), step('b'), step('c')];
    const result = align(trace, trace, { order: 'strict' });
    expect(result.score).toBe(1);
    expect(ops(result.script)).toEqual(['match', 'match', 'match']);
  });

  it('reports an inserted step as unexpected and keeps the rest aligned', () => {
    const result = align(
      [step('a'), step('b'), step('c')],
      [step('a'), step('x'), step('b'), step('c')],
      { order: 'strict' },
    );
    expect(result.pairs).toHaveLength(3);
    expect(result.unexpected).toEqual([1]);
    expect(ops(result.script)).toEqual(['match', 'unexpected', 'match', 'match']);
  });

  it('reports a dropped step as missing', () => {
    const result = align([step('a'), step('b'), step('c')], [step('a'), step('c')], {
      order: 'strict',
    });
    expect(result.missing).toEqual([1]);
    expect(ops(result.script)).toEqual(['match', 'missing', 'match']);
  });

  it('reports a replaced step as one missing plus one unexpected', () => {
    const result = align([step('a'), step('b')], [step('a'), step('z')], { order: 'strict' });
    expect(result.pairs).toHaveLength(1);
    expect(result.missing).toEqual([1]);
    expect(result.unexpected).toEqual([1]);
  });

  it('emits the script in trajectory order', () => {
    const result = align(
      [step('a'), step('b'), step('c')],
      [step('a'), step('c'), step('d')],
      { order: 'strict' },
    );
    const seenExpected = (result.script ?? []).flatMap((op) =>
      op.op === 'unexpected' ? [] : [op.expectedIndex],
    );
    expect([...seenExpected].sort((a, b) => a - b)).toEqual(seenExpected);
  });

  it('disagrees with order free on a swapped pair, which is why the option is required', () => {
    const want = [step('read'), step('write')];
    const got = [step('write'), step('read')];
    expect(align(want, got, { order: 'free' }).score).toBe(1);
    expect(align(want, got, { order: 'strict' }).score).toBe(0.5);
  });

  it('never crosses two matches', () => {
    const result = align([step('a'), step('b')], [step('b'), step('a')], { order: 'strict' });
    const matches = (result.script ?? []).filter((op) => op.op === 'match');
    expect(matches).toHaveLength(1);
  });

  it('carries the argument distance into the script', () => {
    const tolerance: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', absolute: 4 } }];
    const result = align([step('t', { n: 0 })], [step('t', { n: 2 })], {
      order: 'strict',
      tolerance,
    });
    expect(result.pairs[0]?.distance).toBe(500);
    expect(result.pairs[0]?.exact).toBe(false);
    expect(result.distance).toBe(500);
  });

  it('prefers matching over a pair of gaps when the cost is otherwise equal', () => {
    const result = align([step('a')], [step('a')], { order: 'strict' });
    expect(ops(result.script)).toEqual(['match']);
  });

  it('minimises gaps before distance', () => {
    // Matching both pairs costs some distance; dropping one of them costs a
    // gap. Gaps come first, so both pairs are matched.
    const tolerance: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', absolute: 5 } }];
    const result = align(
      [step('t', { n: 0 }), step('t', { n: 0 })],
      [step('t', { n: 5 }), step('t', { n: 5 })],
      { order: 'strict', tolerance },
    );
    expect(result.pairs).toHaveLength(2);
    expect(result.distance).toBe(2000);
  });

  it('handles an empty expectation', () => {
    const result = align([], [step('a')], { order: 'strict' });
    expect(ops(result.script)).toEqual(['unexpected']);
    expect(result.score).toBe(0);
  });

  it('handles two empty trajectories', () => {
    const result = align([], [], { order: 'strict' });
    expect(result.script).toEqual([]);
    expect(result.score).toBe(1);
  });

  it('aligns a long prefix with a long suffix rewrite', () => {
    const want = [step('a'), step('b'), step('c'), step('d')];
    const got = [step('a'), step('b'), step('x'), step('y')];
    const result = align(want, got, { order: 'strict' });
    expect(result.pairs.map((p) => p.expectedIndex)).toEqual([0, 1]);
    expect(result.missing).toEqual([2, 3]);
    expect(result.unexpected).toEqual([2, 3]);
  });
});

describe('options', () => {
  it('refuses to guess an order', () => {
    expect(codeOf(() => align([], [], {} as never))).toBe('badOptions');
  });

  it('says what the two orders mean when it refuses', () => {
    try {
      align([], [], {} as never);
      expect.unreachable();
    } catch (error) {
      const message = (error as AlignError).message;
      expect(message).toContain('"strict"');
      expect(message).toContain('"free"');
    }
  });

  it('rejects an unknown order', () => {
    expect(codeOf(() => align([], [], { order: 'loose' as never }))).toBe('badOptions');
  });

  it('rejects a trajectory longer than maxSteps', () => {
    const long = Array.from({ length: 5 }, (_, i) => step(`s${i}`));
    expect(codeOf(() => align(long, [], { order: 'free', maxSteps: 4 }))).toBe('tooLarge');
  });

  it('checks the actual trajectory against maxSteps too', () => {
    const long = Array.from({ length: 5 }, (_, i) => step(`s${i}`));
    expect(codeOf(() => align([], long, { order: 'free', maxSteps: 4 }))).toBe('tooLarge');
  });

  it('rejects a fractional maxSteps', () => {
    expect(codeOf(() => align([], [], { order: 'free', maxSteps: 2.5 }))).toBe('badOptions');
  });

  it('rejects a zero maxSteps', () => {
    expect(codeOf(() => align([], [], { order: 'free', maxSteps: 0 }))).toBe('badOptions');
  });

  it('accepts a raised maxSteps', () => {
    const long = Array.from({ length: 300 }, (_, i) => step(`s${i}`));
    const result = align(long, long, { order: 'free', maxSteps: 400 });
    expect(result.score).toBe(1);
  });

  it('rejects a tolerance option that is not an array', () => {
    expect(codeOf(() => align([], [], { order: 'free', tolerance: {} as never }))).toBe('badOptions');
  });
});
