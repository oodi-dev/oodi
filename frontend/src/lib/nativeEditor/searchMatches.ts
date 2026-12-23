import type { SearchQuery } from '@codemirror/search';
import type { EditorState } from '@codemirror/state';

export interface Match {
  from: number;
  to: number;
}

const has = (bits: Uint32Array, at: number) => (bits[at >> 5] & (1 << (at & 31))) !== 0;

const set = (bits: Uint32Array, at: number) => void (bits[at >> 5] |= 1 << (at & 31));

function ones(word: number) {
  word -= (word >>> 1) & 0x55555555;
  word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/** How many bits are set up to and including `at`. */
function rank(bits: Uint32Array, at: number) {
  const last = at >> 5;
  let count = 0;
  for (let i = 0; i < last; i++) if (bits[i]) count += ones(bits[i]);
  return count + ones(bits[last] & (-1 >>> (31 - (at & 31))));
}

/** The first set bit from `at` on, or -1. */
function following(bits: Uint32Array, at: number) {
  let i = at >> 5;
  if (i >= bits.length) return -1;
  let word = bits[i] & (-1 << (at & 31));
  while (!word) {
    if (++i === bits.length) return -1;
    word = bits[i];
  }
  return i * 32 + 31 - Math.clz32(word & -word);
}

/** The last set bit up to `at`, or -1. */
function preceding(bits: Uint32Array, at: number) {
  if (at < 0) return -1;
  let i = at >> 5;
  let word = bits[i] & (-1 >>> (31 - (at & 31)));
  while (!word) {
    if (--i < 0) return -1;
    word = bits[i];
  }
  return i * 32 + 31 - Math.clz32(word);
}

/**
 * Every match of a query, as one bit per position for starts and one for the
 * ends of matches that aren't empty: a quarter byte per character however many
 * match. Matches are in order and don't overlap.
 */
export class Matches {
  constructor(
    readonly total: number,
    readonly starts: Uint32Array,
    readonly ends: Uint32Array,
  ) {}

  private at(from: number): Match | null {
    if (from < 0) return null;
    // An empty match has no end before the next start.
    const to = following(this.ends, from + 1);
    const next = following(this.starts, from + 1);
    return { from, to: to < 0 || (next >= 0 && to > next) ? from : to };
  }

  /** The number, from 1, of the match with exactly this range, or 0. */
  number({ from, to }: Match) {
    return has(this.starts, from) && this.at(from)!.to === to ? rank(this.starts, from) : 0;
  }

  first() {
    return this.at(following(this.starts, 0));
  }

  /** The match before or after a selection, wrapping around. An empty match there doesn't repeat. */
  step({ from, to }: Match, backward: boolean): Match | null {
    const empty = from === to && this.number({ from, to }) > 0;
    if (!backward) return this.at(following(this.starts, empty ? to + 1 : to)) ?? this.first();
    let match = this.at(preceding(this.starts, empty ? from - 1 : from));
    if (match && match.to > from) match = this.at(preceding(this.starts, match.from - 1));
    return match ?? this.at(preceding(this.starts, this.starts.length * 32 - 1));
  }
}

/** Runs the query's own cursor from the start of the text, once. */
export function findMatches(query: SearchQuery, state: EditorState, found?: (first: Match) => void): Matches {
  const words = (state.doc.length >> 5) + 1;
  const starts = new Uint32Array(words);
  const ends = new Uint32Array(words);
  let total = 0;
  const cursor = query.getCursor(state);
  for (let hit = cursor.next(); !hit.done; hit = cursor.next()) {
    const { from, to } = hit.value;
    if (!total++) found?.({ from, to });
    set(starts, from);
    if (to > from) set(ends, to);
  }
  return new Matches(total, starts, ends);
}
