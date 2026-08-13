# trajectory-align

Compare the steps an agent was supposed to take against the steps it actually took, either as a sequence or as an unordered set of calls, with tolerance applied per argument.

```ts
import { align } from 'trajectory-align';

const expected = [
  { name: 'search', args: { query: 'red boots', limit: 10 } },
  { name: 'search', args: { query: 'red boots', limit: 10 } },
  { name: 'add_to_cart', args: { sku: 'RB-42', qty: 1 } },
];

const actual = [
  { name: 'add_to_cart', args: { qty: 1, sku: 'RB-42' } },
  { name: 'search', args: { limit: 12, query: 'Red Boots ' } },
];

const result = align(expected, actual, {
  order: 'free',
  tolerance: [
    { path: 'limit', match: { kind: 'number', absolute: 5 } },
    { tool: 'search', path: 'query', match: { kind: 'string', trim: true, caseInsensitive: true } },
  ],
});

result.score;      // 0.6666666666666666
result.pairs;      // [{ expectedIndex: 0, actualIndex: 1, distance: 401, exact: false },
                   //  { expectedIndex: 2, actualIndex: 0, distance: 0,   exact: true  }]
result.missing;    // [1]  the second search never happened
result.unexpected; // []
```

Zero runtime dependencies. Node 18 or newer.

## The order-free comparison is four lines and wrong three ways at once

The four line version is a set intersection over serialized calls, and every one of its failures returns a number rather than an error, so nothing tells you the score is wrong.

### 1. Set intersection collapses multiplicity

The trajectory above expects two searches and got one. Intersecting sets of serialized calls reports every expected call as present, because the one search that did happen satisfies both of them:

```ts
const seen = new Set(actual.map(JSON.stringify));
expected.filter((s) => seen.has(JSON.stringify(s))).length; // 3 of 3
```

A dropped retry, a charge that ran once instead of twice, a page of results never fetched: all of them score as a perfect run. Steps here are matched one to one, so a duplicate on either side has to find its own partner or be reported.

### 2. Greedy first fit finds a maximal matching, not a maximum one

Once arguments have tolerance, one expected step can be compatible with several actual steps, and the comparison becomes a bipartite matching problem. The natural implementation walks the expected steps and takes the first compatible actual step that is still free. That produces a matching nobody can extend, which is not the same as one nobody can beat.

With `{ path: 'n', match: { kind: 'number', absolute: 2 } }`:

```
expected              actual
n: 1  ----------------  n: 3     |1 - 3| = 2, inside the window
      \
n: 5  --\-------------  n: 1     |5 - 1| = 4, outside it
         \_____________/
```

First fit gives `n: 1` the step it sees first, `n: 3`, and then `n: 5` has nothing left. One pair. The maximum matching is two: `n: 1` with `n: 1`, and `n: 5` with `n: 3`. Feed the same two actual steps in the other order and first fit finds both, so the score depends on how the log was written rather than on what the agent did.

This module runs a real minimum cost maximum cardinality bipartite matching: a successive shortest path minimum cost flow with Johnson potentials, so each augmentation is a Dijkstra over non negative reduced costs. Augmenting until no path remains gives maximum cardinality. Taking the cheapest path each time gives the smallest total argument distance among the matchings of that size, which is why two candidates that are both exact beat a crossed pairing that is merely inside tolerance.

### 3. Deep equality splits permuted argument keys

`{ query: 'red boots', limit: 10 }` and `{ limit: 10, query: 'red boots' }` are the same call. `JSON.stringify` makes them different strings, and any comparison built on it reports a step the agent took correctly as missing. In the sample above the `add_to_cart` arguments arrive in the opposite order and still match exactly.

Arguments are encoded canonically before anything else happens: object keys sorted at every level of the tree, `-0` folded into `0`, arrays left in order because two calls that passed the same items in a different order really are different calls.

Canonicalisation is also where the module refuses input rather than guessing:

| input | why it is refused |
| --- | --- |
| `NaN` | Not equal to itself and inside no window, so the step could never match anything and would be reported as missing with nothing to explain why. |
| `Infinity` | A tolerance window around it admits everything or nothing depending on which side the other value falls. |
| `undefined` as a value | An explicit `undefined` and an absent key are different under deep equality and identical once serialized. |
| `Date`, `Map`, class instances | Canonical encoding walks own enumerable properties, so two instances that mean different things could encode identically. |
| `bigint`, `symbol`, functions | No JSON form, so every value at that path would compare as equal. |
| reference cycles | The encoder is a depth first walk and would not terminate. |

### 4. Ties, which is the part that makes two runs disagree

Two matchings can have the same number of pairs and the same total distance. Whichever one the loop happens to produce is then an answer that changes when the input is reordered, or when the implementation is touched. The tie-break here is documented and depends on the content of the trajectories only:

1. Rows and columns are handed to the matcher sorted by the canonical encoding of the step, with the original index breaking ties. Two steps that sort equal are byte identical, so choosing between them cannot change any distance in the matrix.
2. Dijkstra settles the lowest numbered unsettled node whenever two distances tie, and node numbers follow that canonical order.

The consequence is the property worth testing: permuting the actual trajectory moves indexes around but never changes the score, the total distance, or which steps are considered matched.

Distances are integers, in thousandths of the tolerance window that admitted the pair. Floating point addition is not associative, so a matcher that compares two candidate matchings by summing float distances can prefer one of them purely because of the order the additions happened in. A difference too small to register on that scale still costs 1, so an inexact pair can never tie with an exact one.

## Order matters, so you have to say whether it does

`order` is required and has no default. A run that made the same two calls in the opposite sequence scores 1 under `free` and 0.5 under `strict`, and defaulting either way would silently decide what the evaluation means.

`strict` is a Needleman-Wunsch alignment over the same compatibility matrix, minimising the number of unmatched steps first and the total argument distance second. The two objectives are kept as a pair rather than folded into a single number with a gap penalty: any constant large enough to work today stops working the moment a tolerance window is wide enough to produce a distance above it, at which point the alignment starts quietly preferring to drop a step over matching it.

```ts
align([{ name: 'read' }, { name: 'write' }], [{ name: 'write' }, { name: 'read' }], { order: 'free' }).score;
// 1

align([{ name: 'read' }, { name: 'write' }], [{ name: 'write' }, { name: 'read' }], { order: 'strict' }).script;
// [{ op: 'unexpected', actualIndex: 0 },
//  { op: 'match', expectedIndex: 0, actualIndex: 1, distance: 0 },
//  { op: 'missing', expectedIndex: 1 }]
```

Equal cost cells in the alignment resolve to a match, then to reporting the expected step missing, then to reporting the actual step unexpected.

## Tolerance rules

A rule is a matcher plus an argument path, optionally scoped to one tool.

```ts
{ path: 'filters.price', match: { kind: 'number', absolute: 0.5, relative: 0.01 } }
{ path: 'items.*.id',    match: { kind: 'exact' } }
{ path: 'meta.**',       match: { kind: 'ignore' } }
{ tool: 'search', path: 'query', match: { kind: 'string', trim: true, collapseWhitespace: true } }
```

A `*` segment matches exactly one segment, a trailing `**` matches one or more remaining segments, and array elements are addressed by index. The most specific rule wins: naming a tool beats not naming one, then a literal segment beats `*` beats `**`, then a longer path beats a shorter one.

Two rules of equal specificity that match the same path throw, even when their matchers agree. Picking one would make the result depend on the order the rules happen to be listed in, which is not something a caller can reason back from the output, and agreement today is not agreement after somebody edits one of them.

A number rule aimed at a string, or at a whole subtree, also throws. The alternative is falling back to some other comparison, which leaves a rule that looks applied and is doing something else.

`ignore` is the only matcher that forgives a key being present on one side and absent on the other. Everything else treats that as the real difference it is, because an agent that stopped sending an argument would otherwise keep scoring perfectly.

## Known limitations

**Order-free alignment is quadratic in the edges and runs one shortest path search per matched pair.** `maxSteps` defaults to 256 and throws rather than letting a pair of long trajectories look like a hang. Raise it deliberately, or align in segments.

**The tie-break is stable at the level of content, not of index.** Two byte identical actual steps are interchangeable, so which of their indexes is reported can differ between two orderings of the same input. The score, the total distance, and the matched step contents do not.

**A relative bound collapses near zero**, since it is a fraction of the values themselves. Use an absolute bound, or both, for anything that can be zero.

**Distances from different paths are summed on one scale.** A step with six tolerant leaves can accumulate a larger distance than a step with one, so `distance` ranks candidate pairings for the same tool and is not a comparable measure across tools. `score` counts pairs only and says nothing about how close they were.

**Array order is always significant.** There is no per-path rule that treats an array as a set, so sort before aligning if the tool does not care about order.

**`strict` has no transposition operation.** Two adjacent steps in the wrong order cost two gaps rather than one, the way a Damerau style edit distance would charge it.

**Tool names are compared exactly.** There is no aliasing, prefix matching, or fuzzy name comparison, so a rename between the expected and actual trajectories reads as one missing step plus one unexpected step.

## Test

```bash
npm install
npm test   # 112 tests: multiplicity, maximum matching, determinism under reordering, tolerance resolution, malformed input
```

The tests carry working copies of the naive set intersection and the naive greedy matcher, and assert that they return the wrong answer on the same inputs this module gets right.

## License

MIT
