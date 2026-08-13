/**
 * Canonical encoding of a step, plus the input validation that makes the
 * encoding trustworthy.
 *
 * Deep equality over argument objects is the third of the three bugs this
 * module exists to avoid. `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` are the same
 * arguments, but they serialize to different strings and a naive comparison
 * calls them different calls. Sorting keys at every level of the tree fixes
 * that, and the same encoding then doubles as the identity used to order
 * steps deterministically.
 *
 * The rejections below all follow one rule: if a value would change meaning
 * on the way through the encoder, refuse it rather than encode something
 * else and report a score computed from it.
 */

export type AlignErrorCode =
  | 'badOptions'
  | 'invalidStep'
  | 'invalidArgument'
  | 'ambiguousTolerance'
  | 'tooLarge';

export class AlignError extends Error {
  constructor(
    message: string,
    readonly code: AlignErrorCode,
  ) {
    super(message);
    this.name = 'AlignError';
  }
}

export interface Step {
  /** Tool or action name. Steps with different names are never compatible. */
  name: string;
  /** JSON shaped arguments: null, booleans, finite numbers, strings, arrays, plain objects. */
  args?: Record<string, unknown>;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

/** Human readable path used only in error messages, so `args.filters.price`. */
function label(path: readonly string[]): string {
  return path.length === 0 ? 'args' : `args.${path.join('.')}`;
}

function constructorName(value: object): string {
  const proto = Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null;
  return proto?.constructor?.name ?? 'object with a null prototype';
}

function encode(value: unknown, path: readonly string[], where: string, seen: Set<object>): string {
  if (value === undefined) {
    throw new AlignError(
      `The argument at ${label(path)} on ${where} is undefined. An explicit undefined and an absent key are different values under deep equality but identical once serialized, so accepting it would make two trajectories that disagree compare as equal. Delete the key if the argument was never sent, or use null if it was sent as an empty value.`,
      'invalidArgument',
    );
  }
  if (value === null) return 'null';

  const type = typeof value;
  if (type === 'boolean') return value === true ? 'true' : 'false';
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') {
    const n = value as number;
    if (Number.isNaN(n)) {
      throw new AlignError(
        `The argument at ${label(path)} on ${where} is NaN. NaN is not equal to itself and is not within any tolerance window, so a step carrying it can never match anything and would be reported as missing with nothing in the result to explain why. Replace it with a finite number, or remove the key if no value was actually sent.`,
        'invalidArgument',
      );
    }
    if (!Number.isFinite(n)) {
      throw new AlignError(
        `The argument at ${label(path)} on ${where} is ${n > 0 ? 'Infinity' : '-Infinity'}. A tolerance window around an infinite value admits either everything or nothing depending on which side the other value falls, so any distance computed from it would be arbitrary. Replace it with a finite number, or put the path under an ignore rule if the value is not meant to be compared.`,
        'invalidArgument',
      );
    }
    // -0 and 0 are different under Object.is but identical for every purpose
    // this module has, and letting them encode differently would split one
    // group of identical steps into two.
    return Object.is(n, -0) ? '0' : String(n);
  }
  if (type === 'bigint' || type === 'symbol' || type === 'function') {
    throw new AlignError(
      `The argument at ${label(path)} on ${where} is a ${type}. Canonical encoding is JSON shaped and a ${type} has no JSON form, so it would either be dropped or throw deep inside the comparison, and every value at that path would then compare as equal. Convert it to a string or a number before calling align.`,
      'invalidArgument',
    );
  }

  const object = value as object;
  if (seen.has(object)) {
    throw new AlignError(
      `The argument at ${label(path)} on ${where} is a reference cycle back to a value already on the path. Canonical encoding is a depth first walk and would not terminate. Break the cycle before comparing, for example by replacing the back reference with an identifier.`,
      'invalidArgument',
    );
  }

  if (Array.isArray(value)) {
    seen.add(object);
    // Array order is preserved. Two calls that passed the same items in a
    // different order are different calls, and callers who disagree can
    // sort before handing the trajectory over.
    const parts = value.map((item, index) => encode(item, [...path, String(index)], where, seen));
    seen.delete(object);
    return `[${parts.join(',')}]`;
  }

  if (!isPlainObject(value)) {
    const name = constructorName(object);
    throw new AlignError(
      `The argument at ${label(path)} on ${where} is a ${name} rather than a plain object or an array. Canonical encoding walks own enumerable properties, so a ${name} would collapse to whichever of those it happens to expose and two instances that mean different things could encode identically. Convert it to a plain value first, for example a Date to an ISO string.`,
      'invalidArgument',
    );
  }

  seen.add(object);
  const keys = Object.keys(value).sort();
  const parts = keys.map(
    (key) => `${JSON.stringify(key)}:${encode(value[key], [...path, key], where, seen)}`,
  );
  seen.delete(object);
  return `{${parts.join(',')}}`;
}

/**
 * The identity of a step: name plus argument tree, with object keys sorted at
 * every level. Two steps with the same canonical form are interchangeable for
 * every purpose this module has, which is what makes the tie-break in the
 * matcher stable under a reordering of the input.
 */
export function canonicalStep(step: Step, where: string): string {
  if (step === null || typeof step !== 'object') {
    throw new AlignError(
      `${where} is ${step === null ? 'null' : `a ${typeof step}`} rather than a step object. A trajectory is an array of { name, args } records. Build the step, or filter the entry out of the trajectory before aligning.`,
      'invalidStep',
    );
  }
  if (typeof step.name !== 'string' || step.name.length === 0) {
    throw new AlignError(
      `${where} has no usable name (received ${typeof step.name === 'string' ? 'an empty string' : `a ${typeof step.name}`}). The name is the first thing compared and steps with different names are never matched, so an empty one would silently match every other unnamed step in the trajectory. Give the step the tool name it was recorded under.`,
      'invalidStep',
    );
  }
  if (step.args !== undefined && !isPlainObject(step.args)) {
    throw new AlignError(
      `${where} ("${step.name}") has args that are ${Array.isArray(step.args) ? 'an array' : `a ${typeof step.args}`} rather than a plain object. Tolerance rules address arguments by name, so a non object cannot be addressed by any rule and could only ever be compared exactly. Wrap the value in an object under the key the tool actually uses.`,
      'invalidStep',
    );
  }
  return `${JSON.stringify(step.name)}(${encode(step.args ?? {}, [], where, new Set())})`;
}
