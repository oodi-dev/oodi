import { PITCH, type Dot } from './dots';
import { markArt, textArt, type DotMark } from './dotFont';

/** Room at each side of a label, in dots. */
export const PAD = 3;
/** Rows of the display, and the first of its letters. */
export const DISPLAY_ROWS = 13;
export const TEXT_TOP = 3;
/** Between a label and its marks, in dots. */
const MARK_GAP = 4;

/** A name with marks after it, which stay when the name is cut. */
export interface DotLabel {
  text: string;
  marks?: readonly DotMark[];
}

/** In px, as the browser draws it. */
const plainWidths = new Map<string, number>();
let context: CanvasRenderingContext2D | null = null;
let font = '';

/** The font for characters without dots, a CSS `font`. */
export function setPlainFont(next: string) {
  font = next;
  plainWidths.clear();
}

export const plainFont = () => font;

function plainWidth(text: string): number {
  let width = plainWidths.get(text);
  if (width === undefined) {
    context ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    if (context) context.font = font;
    // Without a browser, as in unit tests, a cell of the terminal font.
    width = context?.measureText(text).width ?? [...text].length * 8;
    plainWidths.set(text, width);
  }
  return width;
}

/** In dots. */
export function textWidth(text: string): number {
  return textArt(text)?.width ?? Math.ceil(plainWidth(text) / PITCH);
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

export function labelArt({ text, marks = [] }: DotLabel): LabelArt {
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

/**
 * `label` with its text cut to `room` dots. The first `keep` characters and
 * the marks stay, whatever the room.
 */
export function cutLabel(label: DotLabel, room: number, keep = 0): DotLabel {
  if (labelWidth(label) <= room) return label;
  const chars = [...label.text];
  for (let end = chars.length - 1; end > keep; end--) {
    const cut = { ...label, text: chars.slice(0, end).join('').trimEnd() + '…' };
    if (labelWidth(cut) <= room) return cut;
  }
  return { ...label, text: chars.slice(0, keep).join('').trimEnd() + (keep ? '' : '…') };
}
