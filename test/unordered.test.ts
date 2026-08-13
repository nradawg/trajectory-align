import { describe, expect, it } from 'vitest';
import { align, stepDistance, type Step, type ToleranceRule } from '../src/index.js';

const step = (name: string, args?: Record<string, unknown>): Step =>
  args === undefined ? { name } : { name, args };

/**
 * The two naive comparisons this module exists to replace, written out so the
 * tests can show them producing the wrong number on the same input.
 */
function naiveSetScore(expected: readonly Step[], actual: readonly Step[]): number {
  const seen = new Set(actual.map((s) => JSON.stringify(s)));
  const hits = expected.filter((s) => seen.has(JSON.stringify(s))).length;
  return hits / Math.max(expected.length, actual.length, 1);
}

function naiveGreedyPairs(
  expected: readonly Step[],
  actual: readonly Step[],
  tolerance: readonly ToleranceRule[],
): Array<[number, number]> {
  const used = new Set<number>();
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < expected.length; i++) {
    for (let j = 0; j < actual.length; j++) {
      if (used.has(j)) continue;
      if (stepDistance(expected[i] as Step, actual[j] as Step, tolerance) === null) continue;
      used.add(j);
      pairs.push([i, j]);
      break;
    }
  }
  return pairs;
}

const near2: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', absolute: 2 } }];

describe('multiplicity', () => {
  const expected = [step('charge', { id: 'a' }), step('charge', { id: 'a' }), step('email', { to: 'x' })];
  const actual = [step('charge', { id: 'a' }), step('email', { to: 'x' })];

  it('is collapsed by set intersection, which calls a dropped charge a perfect run', () => {
    expect(naiveSetScore(expected, actual)).toBe(1);
  });

  it('is preserved here: the second charge has nobody to pair with', () => {
    const result = align(expected, actual, { order: 'free' });
    expect(result.pairs).toHaveLength(2);
    expect(result.missing).toHaveLength(1);
    expect(expected[result.missing[0] as number]?.name).toBe('charge');
    expect(result.score).toBeCloseTo(2 / 3, 12);
  });

  it('reports a repeated actual step as unexpected rather than absorbing it', () => {
    const result = align(
      [step('charge', { id: 'a' })],
      [step('charge', { id: 'a' }), step('charge', { id: 'a' })],
      { order: 'free' },
    );
    expect(result.pairs).toHaveLength(1);
    expect(result.unexpected).toEqual([1]);
    expect(result.score).toBe(0.5);
  });

  it('matches three identical calls against three identical calls', () => {
    const three = [step('poll'), step('poll'), step('poll')];
    const result = align(three, three, { order: 'free' });
    expect(result.pairs).toHaveLength(3);
    expect(result.score).toBe(1);
  });

  it('counts duplicates on both sides independently', () => {
    const result = align(
      [step('a'), step('a'), step('b')],
      [step('a'), step('b'), step('b')],
      { order: 'free' },
    );
    expect(result.pairs).toHaveLength(2);
    expect(result.missing).toHaveLength(1);
    expect(result.unexpected).toHaveLength(1);
  });
});

describe('maximum matching, not first fit', () => {
  const expected = [step('s', { q: 'a', n: 1 }), step('s', { q: 'a', n: 5 })];
  const forward = [step('s', { q: 'a', n: 3 }), step('s', { q: 'a', n: 1 })];
  const reversed = [step('s', { q: 'a', n: 1 }), step('s', { q: 'a', n: 3 })];

  it('greedy first fit finds only one pair when the wide step is offered first', () => {
    expect(naiveGreedyPairs(expected, forward, near2)).toHaveLength(1);
  });

  it('greedy first fit finds two on the same steps in the other order', () => {
    expect(naiveGreedyPairs(expected, reversed, near2)).toHaveLength(2);
  });

  it('finds the maximum matching regardless of the order the log was written in', () => {
    expect(align(expected, forward, { order: 'free', tolerance: near2 }).pairs).toHaveLength(2);
    expect(align(expected, reversed, { order: 'free', tolerance: near2 }).pairs).toHaveLength(2);
  });

  it('scores the same in both orders', () => {
    const a = align(expected, forward, { order: 'free', tolerance: near2 });
    const b = align(expected, reversed, { order: 'free', tolerance: near2 });
    expect(a.score).toBe(b.score);
    expect(a.distance).toBe(b.distance);
  });

  it('recovers a third pair that greedy walks straight past', () => {
    const near1 = [{ path: 'n', match: { kind: 'number', absolute: 1 } }] satisfies ToleranceRule[];
    const want = [step('t', { n: 1.5 }), step('t', { n: 0.5 }), step('t', { n: 10 })];
    const got = [step('t', { n: 1 }), step('t', { n: 2 }), step('t', { n: 10 })];
    // Greedy hands n:1 to the first expected step, which had a second option,
    // and the second expected step then has none.
    expect(naiveGreedyPairs(want, got, near1)).toHaveLength(2);
    expect(align(want, got, { order: 'free', tolerance: near1 }).pairs).toHaveLength(3);
  });

  it('leaves an incompatible step unmatched instead of forcing a pair', () => {
    const result = align([step('a'), step('b')], [step('a'), step('c')], { order: 'free' });
    expect(result.pairs).toEqual([{ expectedIndex: 0, actualIndex: 0, distance: 0, exact: true }]);
    expect(result.missing).toEqual([1]);
    expect(result.unexpected).toEqual([1]);
  });
});

describe('minimum cost among the maximum matchings', () => {
  const wide: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', absolute: 3 } }];

  it('prefers the exact pairing over the crossed one when both have two pairs', () => {
    const want = [step('t', { n: 0 }), step('t', { n: 2 })];
    const got = [step('t', { n: 0 }), step('t', { n: 2 })];
    const result = align(want, got, { order: 'free', tolerance: wide });
    expect(result.pairs.map((p) => [p.expectedIndex, p.actualIndex])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(result.distance).toBe(0);
  });

  it('still prefers the cheaper pairing when the actual steps arrive reversed', () => {
    const want = [step('t', { n: 0 }), step('t', { n: 2 })];
    const got = [step('t', { n: 2 }), step('t', { n: 0 })];
    const result = align(want, got, { order: 'free', tolerance: wide });
    expect(result.distance).toBe(0);
    expect(result.pairs.map((p) => [p.expectedIndex, p.actualIndex])).toEqual([
      [0, 1],
      [1, 0],
    ]);
  });

  it('never lets an inexact pair tie with an exact one', () => {
    // A difference small enough to round to zero on the reported scale still
    // costs one, so cardinality never has to be broken by an arbitrary rule.
    const tiny: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', absolute: 1000 } }];
    expect(stepDistance(step('t', { n: 0 }), step('t', { n: 0.0001 }), tiny)).toBe(1);
    expect(stepDistance(step('t', { n: 0 }), step('t', { n: 0 }), tiny)).toBe(0);
  });

  it('adds up the distances of every pair', () => {
    const result = align(
      [step('t', { n: 0 }), step('t', { n: 10 })],
      [step('t', { n: 3 }), step('t', { n: 13 })],
      { order: 'free', tolerance: wide },
    );
    expect(result.pairs).toHaveLength(2);
    expect(result.distance).toBe(2000);
  });
});

describe('determinism under reordering', () => {
  const tolerance: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', absolute: 1 } }];
  const expected = [step('a', { n: 1 }), step('a', { n: 2 }), step('b', { k: 'x' }), step('a', { n: 9 })];
  const base = [step('a', { n: 1.5 }), step('b', { k: 'x' }), step('a', { n: 2 }), step('a', { n: 0.5 })];

  const permutations = [
    [0, 1, 2, 3],
    [3, 2, 1, 0],
    [1, 3, 0, 2],
    [2, 0, 3, 1],
    [0, 3, 2, 1],
    [1, 0, 2, 3],
  ];

  function fingerprint(actual: readonly Step[]): string {
    const result = align(expected, actual, { order: 'free', tolerance });
    return JSON.stringify({
      score: result.score,
      distance: result.distance,
      pairs: result.pairs.map((pair) => [
        pair.expectedIndex,
        JSON.stringify(actual[pair.actualIndex]),
        pair.distance,
      ]),
    });
  }

  it('picks the same steps whichever order the actual trajectory arrives in', () => {
    const seen = permutations.map((order) => fingerprint(order.map((i) => base[i] as Step)));
    for (const one of seen) expect(one).toBe(seen[0]);
  });

  it('returns an identical result on a repeated run', () => {
    const first = align(expected, base, { order: 'free', tolerance });
    const second = align(expected, base, { order: 'free', tolerance });
    expect(second).toEqual(first);
  });

  it('reports a tie the same way every time it is asked', () => {
    // Two actual steps sit exactly the same distance from the expected one,
    // so only the documented tie-break decides. It must decide the same way.
    const want = [step('t', { n: 5 })];
    const got = [step('t', { n: 4 }), step('t', { n: 6 })];
    const runs = [0, 1, 2, 3].map(
      () => align(want, got, { order: 'free', tolerance }).pairs[0]?.actualIndex,
    );
    expect(new Set(runs).size).toBe(1);
  });

  it('resolves a tie by content and not by position', () => {
    const want = [step('t', { n: 5 })];
    const forward = align(want, [step('t', { n: 4 }), step('t', { n: 6 })], {
      order: 'free',
      tolerance,
    });
    const backward = align(want, [step('t', { n: 6 }), step('t', { n: 4 })], {
      order: 'free',
      tolerance,
    });
    const chosen = (result: typeof forward, got: Step[]): unknown =>
      got[result.pairs[0]?.actualIndex as number]?.args?.['n'];
    expect(chosen(forward, [step('t', { n: 4 }), step('t', { n: 6 })])).toBe(
      chosen(backward, [step('t', { n: 6 }), step('t', { n: 4 })]),
    );
  });

  it('keeps pairs sorted by expected index', () => {
    const result = align(expected, base, { order: 'free', tolerance });
    const indexes = result.pairs.map((pair) => pair.expectedIndex);
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
  });
});

describe('degenerate trajectories', () => {
  it('scores two empty trajectories as a match', () => {
    const result = align([], [], { order: 'free' });
    expect(result.score).toBe(1);
    expect(result.pairs).toEqual([]);
  });

  it('scores an empty run against a non empty expectation as zero', () => {
    const result = align([step('a')], [], { order: 'free' });
    expect(result.score).toBe(0);
    expect(result.missing).toEqual([0]);
  });

  it('reports every step of an unexpected run', () => {
    const result = align([], [step('a'), step('b')], { order: 'free' });
    expect(result.score).toBe(0);
    expect(result.unexpected).toEqual([0, 1]);
  });

  it('leaves the script null under order free', () => {
    expect(align([step('a')], [step('a')], { order: 'free' }).script).toBeNull();
  });
});
