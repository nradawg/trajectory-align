/**
 * Minimum cost maximum cardinality bipartite matching.
 *
 * The obvious way to match two unordered trajectories is to walk the expected
 * steps and take the first compatible actual step that is still free. That
 * finds a maximal matching, meaning one that cannot be extended, which is not
 * the same as a maximum one. If E0 is compatible with both A0 and A1 while E1
 * is compatible only with A0, first fit visiting A0 first pairs E0 with A0,
 * leaves E1 with nothing, and reports one match where two exist. Which answer
 * you get depends on the order the actual steps arrive in, so the same pair of
 * trajectories scores differently depending on how the log was written.
 *
 * This is a successive shortest path minimum cost flow over the bipartite
 * graph with a source and a sink, unit capacities everywhere, and Johnson
 * potentials so each augmentation is a Dijkstra over non negative reduced
 * costs. Augmenting until no path remains gives maximum cardinality; taking
 * the cheapest augmenting path each time gives the minimum total distance
 * among the matchings of that cardinality.
 *
 * TIE-BREAK. Two matchings can have the same cardinality and the same total
 * distance, so the caller gets a documented rule rather than whatever the loop
 * happened to do. Rows and columns arrive already sorted by the canonical
 * encoding of the step, with the original index breaking ties, and two steps
 * that sort equal are byte identical so the choice between them cannot change
 * any distance in the matrix. Dijkstra then settles the lowest numbered
 * unsettled node whenever two distances tie. Together those make the result a
 * function of the content of the two trajectories and nothing else: reordering
 * the input moves indexes around but never changes which steps are matched.
 */

export interface MatchingResult {
  /** Pairs of [row, column] indexes into the cost matrix, ascending by row. */
  pairs: Array<[number, number]>;
  /** Sum of the matched costs. */
  distance: number;
}

export function minCostMaxMatching(
  cost: ReadonlyArray<ReadonlyArray<number | null>>,
  columns: number,
): MatchingResult {
  const rows = cost.length;
  const source = rows + columns;
  const sink = source + 1;
  const nodeCount = sink + 1;

  const head: number[] = new Array<number>(nodeCount).fill(-1);
  const nextEdge: number[] = [];
  const target: number[] = [];
  const capacity: number[] = [];
  const weight: number[] = [];

  const addEdge = (from: number, to: number, cap: number, cst: number): void => {
    target.push(to);
    capacity.push(cap);
    weight.push(cst);
    nextEdge.push(head[from] as number);
    head[from] = target.length - 1;

    target.push(from);
    capacity.push(0);
    weight.push(-cst);
    nextEdge.push(head[to] as number);
    head[to] = target.length - 1;
  };

  for (let i = 0; i < rows; i++) addEdge(source, i, 1, 0);
  for (let j = 0; j < columns; j++) addEdge(rows + j, sink, 1, 0);
  for (let i = 0; i < rows; i++) {
    const row = cost[i] as ReadonlyArray<number | null>;
    for (let j = 0; j < columns; j++) {
      const value = row[j];
      if (value !== null && value !== undefined) addEdge(i, rows + j, 1, value);
    }
  }

  const potential = new Array<number>(nodeCount).fill(0);
  const distance = new Array<number>(nodeCount).fill(0);
  const arrival = new Array<number>(nodeCount).fill(-1);
  const settled = new Array<boolean>(nodeCount).fill(false);
  let total = 0;

  for (;;) {
    distance.fill(Number.POSITIVE_INFINITY);
    arrival.fill(-1);
    settled.fill(false);
    distance[source] = 0;

    for (;;) {
      // Scanning upward with a strict comparison settles the lowest node
      // index first when two reduced distances tie. That is the documented
      // tie-break, and it is why this is a linear scan rather than a heap.
      let current = -1;
      let best = Number.POSITIVE_INFINITY;
      for (let node = 0; node < nodeCount; node++) {
        if (settled[node] === true) continue;
        const d = distance[node] as number;
        if (d < best) {
          best = d;
          current = node;
        }
      }
      if (current === -1) break;
      settled[current] = true;

      for (let edge = head[current] as number; edge !== -1; edge = nextEdge[edge] as number) {
        if ((capacity[edge] as number) <= 0) continue;
        const next = target[edge] as number;
        const reduced =
          (distance[current] as number) +
          (weight[edge] as number) +
          (potential[current] as number) -
          (potential[next] as number);
        if (reduced < (distance[next] as number)) {
          distance[next] = reduced;
          arrival[next] = edge;
        }
      }
    }

    if (distance[sink] === Number.POSITIVE_INFINITY) break;

    for (let node = 0; node < nodeCount; node++) {
      const d = distance[node] as number;
      // Nodes the search never reached keep their potential. Adding infinity
      // would poison every later reduced cost through this node.
      if (d < Number.POSITIVE_INFINITY) potential[node] = (potential[node] as number) + d;
    }

    for (let node = sink; node !== source; ) {
      const edge = arrival[node] as number;
      capacity[edge] = (capacity[edge] as number) - 1;
      capacity[edge ^ 1] = (capacity[edge ^ 1] as number) + 1;
      total += weight[edge] as number;
      node = target[edge ^ 1] as number;
    }
  }

  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < rows; i++) {
    for (let edge = head[i] as number; edge !== -1; edge = nextEdge[edge] as number) {
      const next = target[edge] as number;
      // Edges out of a row node lead either back to the source or forward to
      // a column node; a forward edge with no capacity left carries the unit
      // of flow that represents this pair.
      if (next < rows || next >= rows + columns) continue;
      if ((capacity[edge] as number) === 0) {
        pairs.push([i, next - rows]);
        break;
      }
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return { pairs, distance: total };
}
