/**
 * trajectory-align: compare what an agent was supposed to do against what it
 * did, either as a sequence or as a set of calls.
 *
 * The order-free half is where the obvious implementation goes wrong in three
 * separate ways at once, each of which produces a plausible looking number
 * rather than an error:
 *
 *   set intersection collapses multiplicity, so [charge, charge, email]
 *   against [charge, email] scores as a perfect run (see canonical.ts and the
 *   one to one matching in matching.ts);
 *
 *   greedy first fit finds a maximal matching rather than a maximum one, so
 *   the score depends on the order the log was written in (see matching.ts);
 *
 *   deep equality splits permuted argument keys into different calls (see
 *   canonical.ts).
 *
 * Ties in the matching are resolved by a rule documented in matching.ts that
 * depends on the content of the trajectories and nothing else.
 */

export { AlignError, type AlignErrorCode, type Step } from './canonical.js';
export {
  align,
  stepDistance,
  type Alignment,
  type AlignOptions,
  type AlignedPair,
  type EditOp,
  type Order,
} from './align.js';
export { SCALE, type Matcher, type ToleranceRule } from './tolerance.js';
