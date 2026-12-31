import { PITCH, type Dot } from './dots';
import { glyphWidth, markArt, textArt, type DotMark } from './dotFont';

/** Room at each side of a label, in dots. */
export const PAD = 3;
/** Rows of the display, and the first of its letters. */
export const DISPLAY_ROWS = 13;
export const TEXT_TOP = 3;
/** Stands for the armed prefix, whatever key it is. */
export const PREFIX_TEXT = '[prefix]';
/** Between a label and its marks, in dots. */
const MARK_GAP = 4;

/** A name with marks after it, which stay when the name is cut. */
export interface DotLabel {
  text: string;
  marks?: readonly DotMark[];
}

/** In px, as the browser draws it, of whole names and those that were cut. */
const plainWidths = new Map<string, number>();
let context: CanvasRenderingContext2D | null = null;
let font = '';
/** So many names are measured once. */
const KNOWN_WIDTHS = 500;

/** The font for characters without dots, a CSS `font`. */
export function setPlainFont(next: string) {
  font = next;
  plainWidths.clear();
  arts = new WeakMap();
}

export const plainFont = () => font;

function measurePlain(text: string): number {
  context ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (context) context.font = font;
  // Without a browser, as in unit tests, a cell of the terminal font.
  return context?.measureText(text).width ?? [...text].length * 8;
}

function plainWidth(text: string): number {
  let width = plainWidths.get(text);
  if (width === undefined) {
    width = measurePlain(text);
    if (plainWidths.size >= KNOWN_WIDTHS) plainWidths.clear();
    plainWidths.set(text, width);
  }
  return width;
}

/** Null if a character has no dots. */
function dotWidth(text: string): number | null {
  let width = 0;
  for (const char of text) {
    const glyph = glyphWidth(char);
    if (glyph === null) return null;
    width += glyph + 1;
  }
  return Math.max(0, width - 1);
}

/** In dots. */
export function textWidth(text: string): number {
  return dotWidth(text) ?? Math.ceil(plainWidth(text) / PITCH);
}

/** A label's width with its padding, in dots. */
export function labelWidth({ text, marks = [] }: DotLabel): number {
  return 2 * PAD + textWidth(text) + marks.reduce((sum, mark) => sum + MARK_GAP + markArt(mark).width, 0);
}

export interface LabelArt {
  /** Dots of the text, from the label's left edge and the display's top. */
  dots: Dot[];
  marks: { mark: DotMark; dots: Dot[] }[];
  /** Shown in the regular font instead, as a character has no dots. */
  plain: { text: string; x: number; width: number } | null;
}

const place = (dots: readonly Dot[], x: number, y: number) => dots.map(([dx, dy]): Dot => [x + dx, y + dy]);

let arts = new WeakMap<DotLabel, LabelArt>();

/** Kept with the label. */
export function labelArt(label: DotLabel): LabelArt {
  let art = arts.get(label);
  if (!art) arts.set(label, (art = drawLabel(label)));
  return art;
}

function drawLabel({ text, marks = [] }: DotLabel): LabelArt {
  const art = textArt(text);
  let x = PAD + textWidth(text);
  return {
    dots: art ? place(art.dots, PAD, TEXT_TOP) : [],
    plain: art ? null : { text, x: PAD, width: textWidth(text) },
    marks: marks.map((mark) => {
      const { dots, width } = markArt(mark);
      const placed = place(dots, x + MARK_GAP, TEXT_TOP);
      x += MARK_GAP + width;
      return { mark, dots: placed };
    }),
  };
}

/** The first `count` characters. */
export function firstChars(text: string, count: number): string {
  let end = 0;
  for (const char of text) {
    if (count-- <= 0) break;
    end += char.length;
  }
  return text.slice(0, end);
}

const cutAt = (text: string, end: number) => text.slice(0, end).trimEnd() + '…';

/**
 * `label` with its text cut to `room` dots. The first `keep` characters and
 * the marks stay, whatever the room.
 */
export function cutLabel(label: DotLabel, room: number, keep = 0): DotLabel {
  const { text } = label;
  const free = room - labelWidth({ ...label, text: '' });
  if (free >= 0 && textWidth(text) <= free) return label;
  const ellipsis = glyphWidth('…')!;
  /** The end of the longest start that fits with an ellipsis. */
  let fits = 0;
  let [end, count] = [0, 0];
  // Up to a character without dots, their widths add up.
  let [width, solid] = [0, 0];
  let dotted = true;
  /** Ends of starts in the regular font. */
  const plain: number[] = [];
  for (const char of text) {
    const glyph: number | null = dotted ? glyphWidth(char) : null;
    dotted = glyph !== null;
    end += char.length;
    count++;
    if (glyph !== null) {
      width += glyph + 1;
      // Spaces before the ellipsis go.
      if (char !== ' ') solid = width;
      if (count > keep && end < text.length && solid + ellipsis <= free) fits = end;
    } else if (count > keep && end < text.length) plain.push(end);
    // Hardly a name has so many characters in the room.
    if (plain.length > 4 * Math.max(0, free)) break;
  }
  let [low, high] = [0, plain.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (Math.ceil(measurePlain(cutAt(text, plain[middle])) / PITCH) <= free) low = middle + 1;
    else high = middle;
  }
  if (low) fits = plain[low - 1];
  if (fits) return { ...label, text: cutAt(text, fits) };
  return { ...label, text: firstChars(text, keep).trimEnd() + (keep ? '' : '…') };
}
