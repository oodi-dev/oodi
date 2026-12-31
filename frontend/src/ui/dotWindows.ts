import { cutLabel, firstChars, labelArt, labelWidth, type DotLabel, type LabelArt } from './dotText';
import type { Dot } from './dots';
import type { DotMark } from './dotFont';
import { noise } from './dotBoard';

/** Neighbors shown on each side of the selected window, where they fit. */
const SIDE = 2;
/** Letters of a name that a neighbor needs after its number. */
const LEAST_LETTERS = 3;

/** `3 · dev`. Its number stays when the name is cut. */
export interface WindowLabel extends DotLabel {
  /** The number's length. */
  number: number;
}

/** The columns the windows may use, and the one the selected window is centered on. */
export interface WindowRoom {
  left: number;
  right: number;
  middle: number;
}

export interface RingItem {
  /** The window's position in the list. */
  index: number;
  /** Steps from the selected window, to the left below 0. */
  slot: number;
  x: number;
  width: number;
  label: DotLabel;
}

const mod = (value: number, count: number) => ((value % count) + count) % count;

/** ` · ` and then letters of the name. */
const NAME_START = 3;

const cutWindow = (label: WindowLabel, room: number): DotLabel => {
  const cut = cutLabel(label, room, label.number + NAME_START);
  // Without a letter of the name, only the number.
  return cut.text.length <= label.number + NAME_START ? { ...label, text: label.text.slice(0, label.number) } : cut;
};

/** What a neighbor needs, in dots: its number, a few letters, and its marks. */
function leastWidth(label: WindowLabel) {
  const letters = label.number + NAME_START + LEAST_LETTERS;
  const short = firstChars(label.text, letters + 1) === label.text;
  return labelWidth(short ? label : { ...label, text: firstChars(label.text, letters) + '…' });
}

const numberOf = (label: WindowLabel) => label.text.slice(0, label.number);
/** On each side of the middle, with only its number and marks. */
const leastHalf = (label: WindowLabel) => Math.ceil(labelWidth({ ...label, text: numberOf(label) }) / 2);

/**
 * What any of these windows needs, in dots: on each side of the middle as the
 * current one, with its focus ring, and next to that to show while it has the focus.
 */
export function leastRoom(labels: readonly WindowLabel[]) {
  return {
    middle: Math.max(0, ...labels.map((label) => leastHalf(label) + 1)),
    beside: labels.length > 1 ? Math.max(...labels.map((label) => 1 + labelWidth({ text: numberOf(label) }))) : 0,
  };
}

/** Neighbors to the left and to the right. The one straight across goes on the side its number suggests. */
function sides(count: number, selected: number, side: number): [left: number, right: number] {
  const left = Math.min(side, Math.floor((count - 1) / 2));
  const right = Math.min(side, Math.ceil((count - 1) / 2));
  return right > left && mod(selected + right, count) < selected ? [right, left] : [left, right];
}

/** Steps to another window, the shorter way around. */
export function stepsTo(count: number, from: number, to: number): number {
  const ahead = mod(to - from, count);
  if (ahead * 2 === count) return to > from ? ahead : -ahead;
  return ahead * 2 < count ? ahead : ahead - count;
}

/**
 * The selected window in the middle, with up to two neighbors on each side of
 * a circular list. Where they don't fit, one on each side, then none. Only
 * then is the selected name cut. A window that has the `focus` out of view
 * takes the last place on its side. Without neighbors, it shows beside the
 * selected one, which makes room.
 */
export function ring(
  labels: readonly WindowLabel[],
  selected: number,
  { left, right, middle }: WindowRoom,
  focus: number | null = null,
): RingItem[] {
  const count = labels.length;
  if (!count) return [];
  const own = cutWindow(labels[selected], 2 * Math.min(middle - left, right - middle));
  const width = labelWidth(own);
  const x = middle - (width >> 1);
  const room = [x - left, right - x - width];
  let shown: [number, number] = [0, 0];
  for (let side = SIDE; side > 0; side--) {
    const neighbors = sides(count, selected, side);
    const fits = neighbors.every((n, end) => {
      let needed = 0;
      for (let k = 1; k <= n; k++) needed += 1 + leastWidth(labels[mod(selected + (end ? k : -k), count)]);
      return needed <= room[end];
    });
    if (fits) {
      shown = neighbors;
      break;
    }
  }
  const steps = focus === null ? 0 : stepsTo(count, selected, focus);
  const inView = steps < 0 ? -steps <= shown[0] : steps <= shown[1];
  if (focus !== null && !inView && !(steps < 0 ? shown[0] : shown[1]))
    return withFocused(labels, selected, focus, steps, { left, right, middle });
  const items: RingItem[] = [{ index: selected, slot: 0, x, width, label: own }];
  for (const end of [0, 1]) {
    const sign = end ? 1 : -1;
    const skip = !inView && Math.sign(steps) === sign ? Math.abs(steps) - shown[end] : 0;
    const at = (k: number) => mod(selected + sign * (k + skip), count);
    let free = room[end] - shown[end];
    let edge = end ? x + width + 1 : x - 1;
    for (let k = 1; k <= shown[end]; k++) {
      // The nearer one gets what the next leaves, which is at least half.
      const next = k < shown[end] ? Math.min(labelWidth(labels[at(k + 1)]), free >> 1) : 0;
      const label = cutWindow(labels[at(k)], free - next);
      const size = labelWidth(label);
      items.push({ index: at(k), slot: sign * (k + skip), x: end ? edge : edge - size, width: size, label });
      edge += sign * (size + 1);
      free -= size;
    }
  }
  return items.sort((a, b) => a.slot - b.slot);
}

/**
 * Whether `less` room costs no window anything as the selected one: its name is
 * cut no further, also beside a window with the focus, and it has as many neighbors.
 */
export function fitsAsWell(labels: readonly WindowLabel[], room: WindowRoom, less: WindowRoom): boolean {
  const { middle } = room;
  const [left, right] = [middle - less.left, less.right - middle];
  const widths = labels.map(labelWidth);
  const leasts = labels.map((label) => Math.max(leastHalf(label), Math.ceil(leastWidth(label) / 2)));
  return labels.every((_, selected) => {
    // Next to a whole name on the right, the selected one keeps its half, or what the left side allows.
    const half = Math.max(leasts[selected], Math.min(left, Math.ceil(widths[selected] / 2)));
    const clear = (focus: number) => right > left && right - 1 - widths[focus] >= half;
    const same = (focus: number | null) => {
      const [before, after] = [room, less].map((room) => ring(labels, selected, room, focus));
      const own = (items: RingItem[]) => items.find(({ slot }) => !slot)!.label.text;
      return before.length === after.length && own(before) === own(after) && before;
    };
    const alone = same(null);
    // Only a window without neighbors makes room for the focus.
    return alone && (alone.length > 1 || labels.every((_, focus) => clear(focus) || same(focus)));
  });
}

/** The selected window in the middle, and beside it the one with the focus. */
function withFocused(
  labels: readonly WindowLabel[],
  selected: number,
  focus: number,
  steps: number,
  { left, right, middle }: WindowRoom,
): RingItem[] {
  const sides = [middle - left, right - middle];
  const [own, other] = [labels[selected], labels[focus]];
  const most = (end: number) => sides[end] - leastHalf(own) - 1;
  // On its own side, unless only the other has the room.
  let end = steps < 0 ? 0 : 1;
  if (most(end) < leastWidth(other) && most(1 - end) > most(end)) end = 1 - end;
  // Both keep some letters if they can.
  const fair = sides[end] - Math.ceil(leastWidth(own) / 2) - 1;
  const room = fair >= leastWidth(other) ? fair : most(end);
  let label = cutWindow(other, room);
  if (labelWidth(label) > room) label = { text: numberOf(other) };
  const width = labelWidth(label);
  const block = cutWindow(own, 2 * Math.min(...sides, sides[end] - 1 - width));
  const blockWidth = labelWidth(block);
  const x = middle - (blockWidth >> 1);
  const ahead = mod(steps, labels.length);
  const items: RingItem[] = [
    { index: selected, slot: 0, x, width: blockWidth, label: block },
    end
      ? { index: focus, slot: ahead, x: x + blockWidth + 1, width, label }
      : { index: focus, slot: ahead - labels.length, x: x - 1 - width, width, label },
  ];
  return end ? items : items.reverse();
}

/** A dot of a name between two selections. */
export interface RollDot {
  x: number;
  y: number;
  /** Its mark, or null for the text. */
  mark: DotMark | null;
  /** How far it has turned off, from 0 to 1. */
  off: number;
}

export interface RollName {
  /** Its place in the endless list, which stays the same while it moves. */
  place: number;
  x: number;
  dots: RollDot[];
  plain: { text: string; x: number; width: number; opacity: number }[];
}

export interface RollFrame {
  names: RollName[];
  /** The block's first column and the one after its last. */
  block: [start: number, end: number];
}

/** How far a dot of a name at an end has turned off. It starts at the outer end, and no two are quite alike. */
function turnedOff(progress: number, along: number, x: number, y: number) {
  const late = along * 0.3 + noise(x, y) * 0.2;
  return Math.min(1, Math.max(0, (progress - late) / 0.45));
}

type Glyph = Omit<RollDot, 'off'>;

const glyphs = new WeakMap<LabelArt, Glyph[]>();
function glyphsOf(label: DotLabel): Glyph[] {
  const art = labelArt(label);
  let all = glyphs.get(art);
  if (!all) {
    const { dots, marks } = art;
    const as = (mark: DotMark | null) => (dot: Dot) => ({ x: dot[0], y: dot[1], mark });
    all = [...dots.map(as(null)), ...marks.flatMap(({ mark, dots }) => dots.map(as(mark)))];
    glyphs.set(art, all);
  }
  return all;
}

/** Cut, or whole again: only the dots that differ turn. */
function changeName(a: DotLabel, b: DotLabel, f: number): Pick<RollName, 'dots' | 'plain'> {
  const key = ({ x, y, mark }: Glyph) => `${x} ${y} ${mark}`;
  const [old, next] = [glyphsOf(a), glyphsOf(b)];
  const [oldKeys, nextKeys] = [new Set(old.map(key)), new Set(next.map(key))];
  const plain = [
    [labelArt(a).plain, 1 - f],
    [labelArt(b).plain, f],
  ] as const;
  return {
    dots: [
      ...old.map((dot) => ({ ...dot, off: nextKeys.has(key(dot)) ? 0 : turnedOff(f * 2, 0, dot.x, dot.y) })),
      ...next
        .filter((dot) => !oldKeys.has(key(dot)))
        .map((dot) => ({ ...dot, off: turnedOff(2 - f * 2, 0, dot.x, dot.y) })),
    ],
    plain: plain.flatMap(([text, opacity]) => (text ? [{ ...text, opacity }] : [])),
  };
}

/**
 * The windows between two selections: `spot` 2.25 is a quarter of the way from
 * the third window to the fourth, and the list goes on around in both
 * directions. Names that leave or enter turn off or on dot by dot.
 */
export function rollFrame(ringAt: (selected: number) => RingItem[], spot: number): RollFrame {
  const from = Math.floor(spot);
  const f = spot - from;
  const placed = (at: number) => ringAt(at).map((item) => ({ ...item, place: at + item.slot }));
  const [before, after] = [placed(from), placed(from + 1)];
  type Item = (typeof before)[number];
  const mix = (a: number, b: number) => Math.round(a + (b - a) * f);
  const names: RollName[] = [];

  /** A name at an end, `away` of the way out of view, which it leaves on the side `end`. */
  const pass = ({ place, label, width }: Item, x: number, away: number, end: 'left' | 'right') => {
    const { plain } = labelArt(label);
    names.push({
      place,
      x,
      dots: glyphsOf(label).map((dot) => {
        const along = dot.x / width;
        return { ...dot, off: turnedOff(away, end === 'left' ? along : 1 - along, dot.x, dot.y) };
      }),
      plain: plain ? [{ ...plain, opacity: 1 - turnedOff(away, 0.5, 0, 0) }] : [],
    });
  };
  /** Those only in `items`, lined up beyond the ends of `others`. */
  const beyond = (items: Item[], others: Item[], visit: (item: Item, x: number, end: 'left' | 'right') => void) => {
    const [first, last] = [others[0], others[others.length - 1]];
    let left = first.x;
    for (const item of [...items].reverse())
      if (item.place < first.place) visit(item, (left -= item.width + 1), 'left');
    let right = last.x + last.width + 1;
    for (const item of items) {
      if (item.place <= last.place) continue;
      visit(item, right, 'right');
      right += item.width + 1;
    }
  };

  /** Those only in `items` that belong between two of `others`: a focused window can stand beside one far away. */
  const between = (items: Item[], others: Item[], visit: (item: Item, x: number) => void) => {
    for (const item of items) {
      const previous = others.filter(({ place }) => place <= item.place).pop();
      if (previous && previous.place !== item.place && item.place < others[others.length - 1].place)
        visit(item, previous.x + previous.width + 1);
    }
  };

  between(before, after, (item, x) => pass(item, mix(item.x, x), f, 'right'));
  between(after, before, (item, x) => pass(item, mix(x, item.x), 1 - f, 'right'));
  beyond(before, after, (item, x, end) => pass(item, mix(item.x, x), f, end));
  beyond(after, before, (item, x, end) => pass(item, mix(x, item.x), 1 - f, end));
  for (const a of before) {
    const b = after.find(({ place }) => place === a.place);
    if (b) names.push({ place: a.place, x: mix(a.x, b.x), ...changeName(a.label, b.label, f) });
  }

  const [a, b] = [before.find(({ slot }) => !slot)!, after.find(({ slot }) => !slot)!];
  return { names, block: [mix(a.x, b.x), mix(a.x + a.width, b.x + b.width)] };
}

/** The list on its way to a window. It has the place and speed of a damped spring. */
export interface Roll {
  /** Where it is, in windows. */
  spot: number;
  /** Where it goes. */
  goal: number;
  /** In windows per second. */
  speed: number;
}

/** How fast it gets there, per second. */
const PULL = 15;

/** Moves it on by `seconds`. False once it has arrived. */
export function stepRoll(roll: Roll, seconds: number): boolean {
  const away = roll.spot - roll.goal;
  const push = roll.speed + PULL * away;
  const decay = Math.exp(-PULL * seconds);
  roll.spot = roll.goal + (away + push * seconds) * decay;
  roll.speed = (roll.speed - PULL * push * seconds) * decay;
  if (Math.abs(roll.spot - roll.goal) > 0.004 || Math.abs(roll.speed) > 0.05) return true;
  roll.spot = roll.goal;
  roll.speed = 0;
  return false;
}
