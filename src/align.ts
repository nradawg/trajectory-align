/**
 * The two alignments, and the compatibility matrix they share.
 */

import { AlignError, canonicalStep, type Step } from './canonical.js';
import { minCostMaxMatching } from './matching.js';
import { compareArgs, Tolerances, type ToleranceRule } from './tolerance.js';

export type Order = 'strict' | 'free';

export interface AlignOptions {
  /**
   * REQUIRED. `strict` compares the trajectories as sequences; `free`
   * compares them as multisets of calls.
   */
  order: Order;
  tolerance?: readonly ToleranceRule[];
  /**
   * Largest trajectory either side may have. Default 256.
   */
  maxSteps?: number;
}

export interface AlignedPair {
  expectedIndex: number;
  actualIndex: number;
  /** Integer distance in thousandths of the tolerance window. 0 when exact. */
  distance: number;
  exact: boolean;
}

export type EditOp =
  | { op: 'match'; expectedIndex: number; actualIndex: number; distance: number }
  | { op: 'missing'; expectedIndex: number }
  | { op: 'unexpected'; actualIndex: number };

export interface Alignment {
  order: Order;
  /** Matched pairs, ascending by expectedIndex. */
  pairs: AlignedPair[];
  /** Expected steps with no partner, ascending. */
  missing: number[];
  /** Actual steps with no partner, ascending. */
  unexpected: number[];
  /** Sum of the pair distances. */
  distance: number;
  /**
   * pairs.length divided by the length of the longer trajectory, or 1 when
   * both are empty. Counts pairs only: read `distance` for how close they
   * were.
   */
  score: number;
  /** The edit script, for `strict` only. Null under `free`, where the trajectories have no common sequence to script. */
  script: EditOp[] | null;
}

const DEFAULT_MAX_STEPS = 256;

function requireTrajectory(value: unknown, side: string): readonly Step[] {
  if (!Array.isArray(value)) {
    throw new AlignError(
      `The ${side} trajectory is a ${value === null ? 'null' : typeof value} rather than an array of steps. Both arguments to align are arrays of { name, args } records, in the order the steps were taken. Pass an empty array if the ${side} trajectory really is empty.`,
      'invalidStep',
    );
  }
  return value as readonly Step[];
}

function requireOrder(options: AlignOptions | undefined): Order {
  const order = options?.order;
  if (order === 'strict' || order === 'free') return order;
  throw new AlignError(
    `align requires an explicit order option of "strict" or "free" (received ${order === undefined ? 'nothing' : JSON.stringify(order)}). The two answer different questions and routinely disagree: a run that made the same two calls in the opposite sequence scores 1 under "free" and 0.5 under "strict", so defaulting either way would silently decide what the evaluation means. Pass order: "strict" when the sequence is part of what you are checking, or order: "free" when only the set of calls matters.`,
    'badOptions',
  );
}

function checkSize(steps: readonly Step[], side: string, limit: number): void {
  if (steps.length <= limit) return;
  throw new AlignError(
    `The ${side} trajectory has ${steps.length} steps and maxSteps is ${limit}. Alignment compares every expected step against every actual step and then searches that graph once per matched pair, so the work grows faster than the input and a pair of long trajectories can look like a hang rather than a result. Raise maxSteps deliberately once you know the cost, or align the trajectories in segments.`,
    'tooLarge',
  );
}

function resolveMaxSteps(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_STEPS;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AlignError(
      `maxSteps is ${JSON.stringify(value)}, which is not a positive integer. It is a guard against an alignment that would take longer than anyone is waiting for, and a fractional or negative guard would either never fire or always fire. Pass a whole number of steps, or leave it out for the default of ${DEFAULT_MAX_STEPS}.`,
      'badOptions',
    );
  }
  return value;
}

/**
 * Row i column j is the distance from expected[i] to actual[j], or null when
 * they cannot be matched at all.
 */
function buildCosts(
  expected: readonly Step[],
  actual: readonly Step[],
  tolerances: Tolerances,
): Array<Array<number | null>> {
  const costs: Array<Array<number | null>> = [];
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i] as Step;
    const row: Array<number | null> = new Array<number | null>(actual.length).fill(null);
    for (let j = 0; j < actual.length; j++) {
      const a = actual[j] as Step;
      if (e.name !== a.name) continue;
      row[j] = compareArgs(e.args ?? {}, a.args ?? {}, e.name, tolerances);
    }
    costs.push(row);
  }
  return costs;
}

/** Indexes sorted by canonical form, with the original index breaking ties. */
function canonicalOrder(keys: readonly string[]): number[] {
  return keys
    .map((_, index) => index)
    .sort((a, b) => {
      const left = keys[a] as string;
      const right = keys[b] as string;
      if (left < right) return -1;
      if (left > right) return 1;
      return a - b;
    });
}

function assemble(
  order: Order,
  pairs: AlignedPair[],
  expectedLength: number,
  actualLength: number,
  script: EditOp[] | null,
): Alignment {
  pairs.sort((a, b) => a.expectedIndex - b.expectedIndex);
  const matchedExpected = new Set(pairs.map((pair) => pair.expectedIndex));
  const matchedActual = new Set(pairs.map((pair) => pair.actualIndex));
  const missing: number[] = [];
  const unexpected: number[] = [];
  for (let i = 0; i < expectedLength; i++) if (!matchedExpected.has(i)) missing.push(i);
  for (let j = 0; j < actualLength; j++) if (!matchedActual.has(j)) unexpected.push(j);
  const longest = Math.max(expectedLength, actualLength);
  return {
    order,
    pairs,
    missing,
    unexpected,
    distance: pairs.reduce((sum, pair) => sum + pair.distance, 0),
    score: longest === 0 ? 1 : pairs.length / longest,
    script,
  };
}

function alignFree(
  expected: readonly Step[],
  actual: readonly Step[],
  costs: ReadonlyArray<ReadonlyArray<number | null>>,
  expectedKeys: readonly string[],
  actualKeys: readonly string[],
): Alignment {
  // Handing the matcher rows and columns in canonical order is what makes the
  // answer independent of the order the steps were logged in. Two steps that
  // sort equal here are byte identical, so swapping them cannot change any
  // cost in the matrix and cannot change which steps end up matched.
  const rowOrder = canonicalOrder(expectedKeys);
  const columnOrder = canonicalOrder(actualKeys);
  const matrix = rowOrder.map((i) => {
    const row = costs[i] as ReadonlyArray<number | null>;
    return columnOrder.map((j) => row[j] ?? null);
  });

  const { pairs } = minCostMaxMatching(matrix, columnOrder.length);
  const resolved: AlignedPair[] = pairs.map(([row, column]) => {
    const expectedIndex = rowOrder[row] as number;
    const actualIndex = columnOrder[column] as number;
    const distance = (costs[expectedIndex] as ReadonlyArray<number | null>)[actualIndex] as number;
    return { expectedIndex, actualIndex, distance, exact: distance === 0 };
  });
  return assemble('free', resolved, expected.length, actual.length, null);
}

/**
 * Needleman-Wunsch over the same compatibility matrix, minimising the number
 * of unmatched steps first and the total distance second.
 *
 * The two objectives are kept as a pair rather than folded into one number.
 * Folding them would need a gap penalty larger than any possible distance,
 * and the moment a tolerance window is wide enough to produce a distance
 * above that constant the alignment starts silently preferring to drop a step
 * over matching it.
 */
function alignStrict(
  expected: readonly Step[],
  actual: readonly Step[],
  costs: ReadonlyArray<ReadonlyArray<number | null>>,
): Alignment {
  const n = expected.length;
  const m = actual.length;
  const width = m + 1;
  const gaps = new Array<number>((n + 1) * width).fill(0);
  const distance = new Array<number>((n + 1) * width).fill(0);
  const choice = new Array<number>((n + 1) * width).fill(-1);

  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (i === 0 && j === 0) continue;
      const here = i * width + j;
      let bestGaps = Number.POSITIVE_INFINITY;
      let bestDistance = Number.POSITIVE_INFINITY;
      let bestChoice = -1;

      const consider = (candidateGaps: number, candidateDistance: number, op: number): void => {
        if (
          candidateGaps < bestGaps ||
          (candidateGaps === bestGaps && candidateDistance < bestDistance)
        ) {
          bestGaps = candidateGaps;
          bestDistance = candidateDistance;
          bestChoice = op;
        }
      };

      // TIE-BREAK. The options are considered in this order and a later one
      // only wins when it is strictly better, so an equal cost resolves to a
      // match, then to reporting the expected step missing, then to reporting
      // the actual step unexpected.
      if (i > 0 && j > 0) {
        const cost = (costs[i - 1] as ReadonlyArray<number | null>)[j - 1];
        if (cost !== null && cost !== undefined) {
          const from = (i - 1) * width + (j - 1);
          consider(gaps[from] as number, (distance[from] as number) + cost, 0);
        }
      }
      if (i > 0) {
        const from = (i - 1) * width + j;
        consider((gaps[from] as number) + 1, distance[from] as number, 1);
      }
      if (j > 0) {
        const from = i * width + (j - 1);
        consider((gaps[from] as number) + 1, distance[from] as number, 2);
      }

      gaps[here] = bestGaps;
      distance[here] = bestDistance;
      choice[here] = bestChoice;
    }
  }

  const script: EditOp[] = [];
  const pairs: AlignedPair[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const op = choice[i * width + j] as number;
    if (op === 0) {
      const cost = (costs[i - 1] as ReadonlyArray<number | null>)[j - 1] as number;
      script.push({ op: 'match', expectedIndex: i - 1, actualIndex: j - 1, distance: cost });
      pairs.push({ expectedIndex: i - 1, actualIndex: j - 1, distance: cost, exact: cost === 0 });
      i -= 1;
      j -= 1;
    } else if (op === 1) {
      script.push({ op: 'missing', expectedIndex: i - 1 });
      i -= 1;
    } else {
      script.push({ op: 'unexpected', actualIndex: j - 1 });
      j -= 1;
    }
  }
  script.reverse();
  return assemble('strict', pairs, n, m, script);
}

export function align(
  expectedInput: readonly Step[],
  actualInput: readonly Step[],
  options: AlignOptions,
): Alignment {
  const order = requireOrder(options);
  const limit = resolveMaxSteps(options.maxSteps);
  const expected = requireTrajectory(expectedInput, 'expected');
  const actual = requireTrajectory(actualInput, 'actual');
  checkSize(expected, 'expected', limit);
  checkSize(actual, 'actual', limit);

  const tolerances = new Tolerances(options.tolerance ?? []);
  const expectedKeys = expected.map((step, index) => canonicalStep(step, `expected step ${index}`));
  const actualKeys = actual.map((step, index) => canonicalStep(step, `actual step ${index}`));
  const costs = buildCosts(expected, actual, tolerances);

  return order === 'free'
    ? alignFree(expected, actual, costs, expectedKeys, actualKeys)
    : alignStrict(expected, actual, costs);
}

/**
 * Distance between two individual steps under the same rules the alignment
 * uses, or null when they are not compatible.
 */
export function stepDistance(
  expected: Step,
  actual: Step,
  tolerance: readonly ToleranceRule[] = [],
): number | null {
  canonicalStep(expected, 'the expected step');
  canonicalStep(actual, 'the actual step');
  if (expected.name !== actual.name) return null;
  return compareArgs(expected.args ?? {}, actual.args ?? {}, expected.name, new Tolerances(tolerance));
}
