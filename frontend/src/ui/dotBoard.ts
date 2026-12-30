import { PITCH, RADIUS } from './dots';

/** How a cell can look. Without a color it has no dot. */
export interface Ink {
  color?: string;
  opacity?: number;
  /** Fills the cell under the dot. */
  back?: string;
}

/** Text in the regular font, over cells without dots. */
export interface PlainText {
  text: string;
  /** Its first column and its width in columns. */
  x: number;
  width: number;
  ink: number;
  /** Its ink within the columns of `block`. */
  blockInk: number;
  opacity: number;
  /** The columns it shows in, if not all. */
  clip?: readonly [start: number, end: number];
}

export interface Change {
  now: number;
  /** When each dot starts to turn, in ms from now. */
  delay: (x: number, y: number) => number;
  /** How long it takes, in ms. */
  span?: number;
  /** At once. */
  still?: boolean;
  /** The columns to change. */
  range?: readonly [start: number, end: number];
}

/** A dot part of the way to `ink`: how far, from 0 to 1. Past half it shows its new side. */
export type Turn = readonly [ink: number, progress: number];

/** How long a dot takes to turn over, in ms. */
export const FLIP = 170;

/** The same for a dot every time, but irregular across the board. */
export function noise(x: number, y: number): number {
  const value = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

/**
 * A flip-dot board on a canvas. A cell holds the index of its ink, and only
 * the dots that change turn over. It draws when told to: whoever owns it runs
 * frames while `live`.
 */
export class DotBoard {
  inks: readonly Ink[] = [];
  font = '';
  /** Dims a resting dot of an ink, for the chevrons. The whole board is then drawn each time. */
  shade?: (ink: number, x: number, y: number) => number;
  cols = 0;
  rows = 0;
  private from = new Uint8Array();
  private to = new Uint8Array();
  private start = new Float64Array();
  private span = new Float64Array();
  /** Cells that turn or wait to. */
  private turning = new Set<number>();
  private changed = new Set<number>();
  /** Cells whose turn `put` gave, instead of the clock. */
  private given = new Map<number, Turn>();
  private texts: readonly PlainText[] = [];
  private block: readonly [start: number, end: number] = [0, 0];
  private stale = true;
  private ratio = 1;

  constructor(private canvas: HTMLCanvasElement) {}

  /** Clears the board. The next `set` shows at once. */
  resize(cols: number, rows: number, ratio: number) {
    this.cols = cols;
    this.rows = rows;
    this.ratio = ratio;
    this.canvas.width = Math.round(cols * PITCH * ratio);
    this.canvas.height = Math.round(rows * PITCH * ratio);
    const cells = cols * rows;
    this.from = new Uint8Array(cells);
    this.to = new Uint8Array(cells);
    this.start = new Float64Array(cells);
    this.span = new Float64Array(cells).fill(1);
    this.turning.clear();
    this.changed.clear();
    this.given.clear();
    this.stale = true;
  }

  get live() {
    return this.turning.size > 0;
  }

  /** Draws every cell next time, as after a change of colors. */
  redraw() {
    this.stale = true;
  }

  /** What a cell turns to. */
  target(cell: number) {
    return this.to[cell];
  }

  /** A cell's turn while it lasts, also before it starts. */
  turnAt(cell: number, now: number) {
    if (!this.turning.has(cell) || now >= this.start[cell] + this.span[cell]) return null;
    return { from: this.from[cell], to: this.to[cell], start: this.start[cell], span: this.span[cell] };
  }

  set(cells: Uint8Array, { now, delay, span = FLIP, still = false, range = [0, this.cols] }: Change) {
    for (let y = 0; y < this.rows; y++) {
      for (let x = range[0]; x < range[1]; x++) {
        const i = y * this.cols + x;
        if (still) {
          this.rest(i, cells[i]);
          continue;
        }
        if (this.to[i] === cells[i]) continue;
        const done = this.turning.has(i) ? (now - this.start[i]) / this.span[i] : 1;
        this.changed.add(i);
        if (done < 1 && this.from[i] === cells[i]) {
          // Called back: one that waits stays, and one on its way swings back from there.
          this.from[i] = this.to[i];
          this.to[i] = cells[i];
          if (done <= 0) this.rest(i, cells[i]);
          else this.start[i] = now - (1 - done) * this.span[i];
          continue;
        }
        if (done >= 0.5) this.from[i] = this.to[i];
        this.to[i] = cells[i];
        this.start[i] = now + delay(x, y);
        this.span[i] = span;
        this.turning.add(i);
      }
    }
  }

  /** Shows these columns as they are, with the turns given. */
  put(cells: Uint8Array, [start, end]: readonly [number, number], turns: Map<number, Turn>) {
    for (const cell of this.given.keys()) this.changed.add(cell);
    for (const cell of turns.keys()) this.changed.add(cell);
    this.given = turns;
    for (let y = 0; y < this.rows; y++)
      for (let i = y * this.cols + start; i < y * this.cols + end; i++) this.rest(i, cells[i]);
  }

  /** The text in the regular font. In the columns of `block` it has its other ink. */
  write(texts: readonly PlainText[], block: readonly [start: number, end: number]) {
    if (this.texts.length) this.stale = true;
    this.texts = texts;
    this.block = block;
  }

  private rest(cell: number, ink: number) {
    if (this.to[cell] !== ink || this.turning.has(cell)) this.changed.add(cell);
    this.from[cell] = this.to[cell] = ink;
    this.turning.delete(cell);
  }

  draw(now: number) {
    const g = this.canvas.getContext('2d');
    if (!g) return;
    const { ratio } = this;
    // Text over itself would grow bolder.
    const all = this.stale || !!this.shade || this.texts.length > 0;
    if (all) g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const resting = new Map<string, { color: string; opacity: number; centers: number[] }>();
    const turns: [cx: number, cy: number, turn: Turn][] = [];
    const visit = (i: number) => {
      const x = i % this.cols;
      const y = (i - x) / this.cols;
      let turn = this.given.get(i);
      if (!turn && this.turning.has(i)) {
        const done = (now - this.start[i]) / this.span[i];
        if (done >= 1) {
          this.from[i] = this.to[i];
          this.turning.delete(i);
        } else turn = [done < 0.5 ? this.from[i] : this.to[i], Math.max(0, done)];
      }
      const index = turn ? turn[0] : this.to[i];
      const ink = this.inks[index];
      // Whole device pixels, so fills have no seams at any zoom.
      const [left, right] = [Math.round(x * PITCH * ratio), Math.round((x + 1) * PITCH * ratio)];
      const [top, bottom] = [Math.round(y * PITCH * ratio), Math.round((y + 1) * PITCH * ratio)];
      if (!all) g.clearRect(left, top, right - left, bottom - top);
      if (!ink) return;
      if (ink.back) {
        g.globalAlpha = 1;
        g.fillStyle = ink.back;
        g.fillRect(left, top, right - left, bottom - top);
      }
      if (!ink.color) return;
      const [cx, cy] = [(x + 0.5) * PITCH * ratio, (y + 0.5) * PITCH * ratio];
      if (turn && turn[1] > 0) {
        turns.push([cx, cy, turn]);
        return;
      }
      const opacity = (ink.opacity ?? 1) * (this.shade?.(index, x, y) ?? 1);
      const key = `${index} ${opacity}`;
      let batch = resting.get(key);
      if (!batch) resting.set(key, (batch = { color: ink.color, opacity, centers: [] }));
      batch.centers.push(cx, cy);
    };
    if (all) for (let i = 0; i < this.to.length; i++) visit(i);
    else {
      for (const i of this.changed) visit(i);
      for (const i of this.turning) if (now > this.start[i] && !this.changed.has(i)) visit(i);
    }
    this.changed.clear();
    this.stale = false;

    const radius = RADIUS * ratio;
    for (const { color, opacity, centers } of resting.values()) {
      g.fillStyle = color;
      g.globalAlpha = opacity;
      g.beginPath();
      for (let i = 0; i < centers.length; i += 2) {
        g.moveTo(centers[i] + radius, centers[i + 1]);
        g.arc(centers[i], centers[i + 1], radius, 0, 2 * Math.PI);
      }
      g.fill();
    }
    for (const [cx, cy, [index, done]] of turns) {
      // It turns on a diagonal axis, slow to leave and quick to land.
      const open = Math.abs(Math.cos(Math.PI * done * done * (3 - 2 * done)));
      const ink = this.inks[index];
      g.fillStyle = ink.color!;
      // Its edge catches the light, also of one that is off.
      g.globalAlpha = Math.max(ink.opacity ?? 1, 0.55 * (1 - open));
      g.beginPath();
      g.ellipse(cx, cy, radius, Math.max(0.3 * ratio, radius * open), Math.PI / 4, 0, 2 * Math.PI);
      g.fill();
    }
    this.drawTexts(g);
    g.globalAlpha = 1;
  }

  private drawTexts(g: CanvasRenderingContext2D) {
    const scale = PITCH * this.ratio;
    const [start, end] = this.block;
    g.textBaseline = 'middle';
    g.font = this.font;
    for (const { text, x, width, ink, blockInk, opacity, clip = [0, this.cols] } of this.texts) {
      const [first, last] = [Math.max(x, clip[0]), Math.min(x + width, clip[1])];
      const parts = [
        [first, Math.min(last, start), ink],
        [Math.max(first, start), Math.min(last, end), blockInk],
        [Math.max(first, end), last, ink],
      ] as const;
      for (const [left, right, index] of start < end ? parts : [[first, last, ink] as const]) {
        if (left >= right) continue;
        g.save();
        g.beginPath();
        g.rect(left * scale, 0, (right - left) * scale, this.canvas.height);
        g.clip();
        g.scale(this.ratio, this.ratio);
        g.globalAlpha = opacity;
        g.fillStyle = this.inks[index].color ?? '';
        g.fillText(text, x * PITCH, (this.rows * PITCH) / 2);
        g.restore();
      }
    }
  }
}
