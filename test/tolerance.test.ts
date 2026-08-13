import { describe, expect, it } from 'vitest';
import { align, AlignError, stepDistance, type Step, type ToleranceRule } from '../src/index.js';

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

describe('numeric tolerance', () => {
  const absolute: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', absolute: 2 } }];

  it('matches inside the window and reports how far in', () => {
    expect(stepDistance(step('t', { n: 10 }), step('t', { n: 11 }), absolute)).toBe(500);
  });

  it('accepts a difference exactly on the boundary', () => {
    expect(stepDistance(step('t', { n: 10 }), step('t', { n: 12 }), absolute)).toBe(1000);
  });

  it('rejects a difference just outside the boundary', () => {
    expect(stepDistance(step('t', { n: 10 }), step('t', { n: 12.5 }), absolute)).toBeNull();
  });

  it('is symmetric in the direction of the difference', () => {
    expect(stepDistance(step('t', { n: 12 }), step('t', { n: 10 }), absolute)).toBe(1000);
  });

  it('applies a relative window against the larger magnitude', () => {
    const relative: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', relative: 0.1 } }];
    // The window is 0.1 of 105 rather than of 100, so that swapping the two
    // sides cannot change whether they match.
    expect(stepDistance(step('t', { n: 100 }), step('t', { n: 105 }), relative)).toBe(476);
    expect(stepDistance(step('t', { n: 105 }), step('t', { n: 100 }), relative)).toBe(476);
    expect(stepDistance(step('t', { n: 100 }), step('t', { n: 120 }), relative)).toBeNull();
  });

  it('accepts either bound when both are given', () => {
    const both: ToleranceRule[] = [
      { path: 'n', match: { kind: 'number', absolute: 1, relative: 0.5 } },
    ];
    expect(stepDistance(step('t', { n: 0.5 }), step('t', { n: 1 }), both)).not.toBeNull();
    expect(stepDistance(step('t', { n: 100 }), step('t', { n: 140 }), both)).not.toBeNull();
  });

  it('leaves a relative window around zero effectively closed', () => {
    // Documented in the README: a relative bound is a fraction of the values
    // themselves, so it collapses near zero. Use an absolute bound there.
    const relative: ToleranceRule[] = [{ path: 'n', match: { kind: 'number', relative: 0.5 } }];
    expect(stepDistance(step('t', { n: 0 }), step('t', { n: 0 }), relative)).toBe(0);
    expect(stepDistance(step('t', { n: 0 }), step('t', { n: 0.001 }), relative)).toBeNull();
  });

  it('leaves untouched paths compared exactly', () => {
    expect(stepDistance(step('t', { n: 1, m: 1 }), step('t', { n: 2, m: 2 }), absolute)).toBeNull();
  });

  it('refuses a number rule aimed at a string', () => {
    expect(codeOf(() => stepDistance(step('t', { n: 'ten' }), step('t', { n: 'ten' }), absolute))).toBe(
      'badOptions',
    );
  });

  it('refuses a number rule aimed at a whole subtree', () => {
    const wide: ToleranceRule[] = [{ path: 'body', match: { kind: 'number', absolute: 1 } }];
    expect(codeOf(() => stepDistance(step('t', { body: { n: 1 } }), step('t', { body: { n: 1 } }), wide))).toBe(
      'badOptions',
    );
  });
});

describe('string tolerance', () => {
  const loose: ToleranceRule[] = [
    { path: 'q', match: { kind: 'string', trim: true, caseInsensitive: true, collapseWhitespace: true } },
  ];

  it('costs nothing when the strings are identical', () => {
    expect(stepDistance(step('s', { q: 'Red Boots' }), step('s', { q: 'Red Boots' }), loose)).toBe(0);
  });

  it('costs one when they are only equal after normalising', () => {
    expect(stepDistance(step('s', { q: ' red   BOOTS ' }), step('s', { q: 'Red Boots' }), loose)).toBe(1);
  });

  it('still refuses genuinely different strings', () => {
    expect(stepDistance(step('s', { q: 'red boots' }), step('s', { q: 'blue boots' }), loose)).toBeNull();
  });

  it('applies only the normalisations that were asked for', () => {
    const caseOnly: ToleranceRule[] = [{ path: 'q', match: { kind: 'string', caseInsensitive: true } }];
    expect(stepDistance(step('s', { q: 'A' }), step('s', { q: 'a' }), caseOnly)).toBe(1);
    expect(stepDistance(step('s', { q: 'a ' }), step('s', { q: 'a' }), caseOnly)).toBeNull();
  });

  it('prefers the exactly equal string when both are inside the rule', () => {
    const result = align(
      [step('s', { q: 'boots' })],
      [step('s', { q: 'BOOTS' }), step('s', { q: 'boots' })],
      { order: 'free', tolerance: [{ path: 'q', match: { kind: 'string', caseInsensitive: true } }] },
    );
    expect(result.pairs[0]?.actualIndex).toBe(1);
    expect(result.distance).toBe(0);
  });

  it('refuses a string rule aimed at a number', () => {
    expect(codeOf(() => stepDistance(step('s', { q: 1 }), step('s', { q: 1 }), loose))).toBe('badOptions');
  });
});

describe('ignore', () => {
  const ignoreTrace: ToleranceRule[] = [{ path: 'traceId', match: { kind: 'ignore' } }];

  it('forgives a difference at the path', () => {
    expect(stepDistance(step('t', { traceId: 'a', k: 1 }), step('t', { traceId: 'b', k: 1 }), ignoreTrace)).toBe(0);
  });

  it('forgives the key being present on one side only', () => {
    expect(stepDistance(step('t', { k: 1 }), step('t', { traceId: 'b', k: 1 }), ignoreTrace)).toBe(0);
  });

  it('does not forgive an unrelated missing key', () => {
    expect(stepDistance(step('t', { k: 1 }), step('t', { k: 1, extra: 1 }), ignoreTrace)).toBeNull();
  });

  it('forgives a whole subtree, including its shape', () => {
    const rule: ToleranceRule[] = [{ path: 'meta', match: { kind: 'ignore' } }];
    expect(stepDistance(step('t', { meta: { a: [1, 2] } }), step('t', { meta: 'anything' }), rule)).toBe(0);
  });
});

describe('rule paths', () => {
  it('addresses a nested path', () => {
    const rule: ToleranceRule[] = [{ path: 'filters.price', match: { kind: 'number', absolute: 5 } }];
    expect(stepDistance(step('s', { filters: { price: 100 } }), step('s', { filters: { price: 102 } }), rule)).toBe(400);
  });

  it('addresses an array element by index', () => {
    const rule: ToleranceRule[] = [{ path: 'xs.1', match: { kind: 'number', absolute: 1 } }];
    expect(stepDistance(step('t', { xs: [1, 2] }), step('t', { xs: [1, 3] }), rule)).toBe(1000);
    expect(stepDistance(step('t', { xs: [1, 2] }), step('t', { xs: [2, 2] }), rule)).toBeNull();
  });

  it('matches one segment with a star', () => {
    const rule: ToleranceRule[] = [{ path: 'xs.*', match: { kind: 'number', absolute: 1 } }];
    expect(stepDistance(step('t', { xs: [1, 2] }), step('t', { xs: [2, 3] }), rule)).toBe(2000);
  });

  it('does not let a single star reach across two segments', () => {
    const rule: ToleranceRule[] = [{ path: '*', match: { kind: 'ignore' } }];
    expect(stepDistance(step('t', { a: { b: 1 } }), step('t', { a: { b: 2 } }), rule)).toBe(0);
    const deeper: ToleranceRule[] = [{ path: '*.*.*', match: { kind: 'ignore' } }];
    expect(stepDistance(step('t', { a: { b: 1 } }), step('t', { a: { b: 2 } }), deeper)).toBeNull();
  });

  it('matches any remaining depth with a double star', () => {
    const rule: ToleranceRule[] = [{ path: 'meta.**', match: { kind: 'ignore' } }];
    expect(stepDistance(step('t', { meta: { a: { b: 1 } } }), step('t', { meta: { a: { b: 9 } } }), rule)).toBe(0);
  });

  it('scopes a rule to one tool', () => {
    const rule: ToleranceRule[] = [{ tool: 'search', path: 'n', match: { kind: 'number', absolute: 5 } }];
    expect(stepDistance(step('search', { n: 1 }), step('search', { n: 3 }), rule)).not.toBeNull();
    expect(stepDistance(step('delete', { n: 1 }), step('delete', { n: 3 }), rule)).toBeNull();
  });
});

describe('rule specificity', () => {
  it('prefers a literal segment over a star', () => {
    const rules: ToleranceRule[] = [
      { path: '*', match: { kind: 'ignore' } },
      { path: 'n', match: { kind: 'exact' } },
    ];
    expect(stepDistance(step('t', { n: 1 }), step('t', { n: 2 }), rules)).toBeNull();
    expect(stepDistance(step('t', { n: 1, k: 'a' }), step('t', { n: 1, k: 'b' }), rules)).toBe(0);
  });

  it('prefers a star over a double star', () => {
    const rules: ToleranceRule[] = [
      { path: '**', match: { kind: 'ignore' } },
      { path: '*', match: { kind: 'exact' } },
    ];
    expect(stepDistance(step('t', { n: 1 }), step('t', { n: 2 }), rules)).toBeNull();
    expect(stepDistance(step('t', { a: { b: 1 } }), step('t', { a: { b: 2 } }), rules)).toBe(0);
  });

  it('prefers a rule that names the tool', () => {
    const rules: ToleranceRule[] = [
      { path: 'n', match: { kind: 'ignore' } },
      { tool: 'search', path: 'n', match: { kind: 'exact' } },
    ];
    expect(stepDistance(step('search', { n: 1 }), step('search', { n: 2 }), rules)).toBeNull();
    expect(stepDistance(step('other', { n: 1 }), step('other', { n: 2 }), rules)).toBe(0);
  });

  it('refuses two rules of equal specificity rather than taking the first', () => {
    const rules: ToleranceRule[] = [
      { path: 'a.*', match: { kind: 'ignore' } },
      { path: '*.b', match: { kind: 'exact' } },
    ];
    // Different shapes, but neither is more specific than the other at a.b.
    expect(stepDistance(step('t', { a: { b: 1 } }), step('t', { a: { b: 2 } }), rules)).toBe(0);
    const tied: ToleranceRule[] = [
      { path: 'a.*', match: { kind: 'ignore' } },
      { path: 'a.*', match: { kind: 'exact' } },
    ];
    expect(codeOf(() => stepDistance(step('t', { a: { b: 1 } }), step('t', { a: { b: 2 } }), tied))).toBe(
      'ambiguousTolerance',
    );
  });

  it('refuses two identical rules even when they agree', () => {
    const rules: ToleranceRule[] = [
      { path: 'n', match: { kind: 'ignore' } },
      { path: 'n', match: { kind: 'ignore' } },
    ];
    expect(codeOf(() => stepDistance(step('t', { n: 1 }), step('t', { n: 2 }), rules))).toBe(
      'ambiguousTolerance',
    );
  });

  it('names both rules and the path when it refuses', () => {
    const rules: ToleranceRule[] = [
      { path: 'n', match: { kind: 'ignore' } },
      { path: 'n', match: { kind: 'exact' } },
    ];
    try {
      stepDistance(step('t', { n: 1 }), step('t', { n: 2 }), rules);
      expect.unreachable();
    } catch (error) {
      const message = (error as AlignError).message;
      expect(message).toContain('"n"');
      expect(message).toContain('"t"');
    }
  });
});

describe('rule validation', () => {
  it('rejects an empty path', () => {
    expect(codeOf(() => stepDistance(step('t'), step('t'), [{ path: '', match: { kind: 'exact' } }]))).toBe(
      'badOptions',
    );
  });

  it('rejects an empty segment', () => {
    expect(codeOf(() => stepDistance(step('t'), step('t'), [{ path: 'a..b', match: { kind: 'exact' } }]))).toBe(
      'badOptions',
    );
  });

  it('rejects a double star that is not last', () => {
    expect(codeOf(() => stepDistance(step('t'), step('t'), [{ path: '**.b', match: { kind: 'exact' } }]))).toBe(
      'badOptions',
    );
  });

  it('rejects a number matcher with no bound', () => {
    expect(
      codeOf(() => stepDistance(step('t'), step('t'), [{ path: 'n', match: { kind: 'number' } }])),
    ).toBe('badOptions');
  });

  it('rejects a negative bound', () => {
    expect(
      codeOf(() =>
        stepDistance(step('t'), step('t'), [{ path: 'n', match: { kind: 'number', absolute: -1 } }]),
      ),
    ).toBe('badOptions');
  });

  it('rejects an infinite bound', () => {
    expect(
      codeOf(() =>
        stepDistance(step('t'), step('t'), [
          { path: 'n', match: { kind: 'number', absolute: Number.POSITIVE_INFINITY } },
        ]),
      ),
    ).toBe('badOptions');
  });

  it('rejects an unknown matcher kind', () => {
    expect(
      codeOf(() =>
        stepDistance(step('t'), step('t'), [{ path: 'n', match: { kind: 'fuzzy' } as never }]),
      ),
    ).toBe('badOptions');
  });

  it('rejects a rule with no matcher', () => {
    expect(
      codeOf(() => stepDistance(step('t'), step('t'), [{ path: 'n' } as never])),
    ).toBe('badOptions');
  });

  it('rejects a rule that is not an object', () => {
    expect(codeOf(() => stepDistance(step('t'), step('t'), ['n' as never]))).toBe('badOptions');
  });
});

describe('tolerance changes which steps are reachable', () => {
  it('turns a missing step into a matched one', () => {
    const want = [step('wait', { ms: 1000 })];
    const got = [step('wait', { ms: 1100 })];
    expect(align(want, got, { order: 'free' }).score).toBe(0);
    expect(
      align(want, got, {
        order: 'free',
        tolerance: [{ path: 'ms', match: { kind: 'number', relative: 0.2 } }],
      }).score,
    ).toBe(1);
  });

  it('does not make an exact match inexact', () => {
    const trace = [step('wait', { ms: 1000 })];
    const result = align(trace, trace, {
      order: 'free',
      tolerance: [{ path: 'ms', match: { kind: 'number', relative: 0.5 } }],
    });
    expect(result.pairs[0]?.exact).toBe(true);
    expect(result.distance).toBe(0);
  });
});
