import { DotBoard, noise } from './dotBoard';
import { PITCH } from './dots';
import { isStill } from './motion';

/** How long a plot takes to light up from the left, and how much later the next one starts, in ms. */
const LIGHT_UP = 420;
/** The same for a plot of several segments, which all light up at once. */
const SEGMENTS_LIGHT_UP = 200;
const STAGGER = 60;
const JITTER = 30;

interface Look {
  className: string;
  opacity: number;
}

interface Drawing {
  cols: number;
  rows: number;
  /** An index into the looks for each dot. */
  cells: Uint8Array;
  /** The paths whose opacity changes as they rest. */
  moving: Map<number, Element>;
}

/**
 * When each column lights up, in ms. A blank column separates two segments.
 * Each segment starts from its own left edge, and all end together.
 */
export function sweep(cells: Uint8Array, cols: number, duration: number): number[] {
  const blank = Array.from({ length: cols }, (_, x) => {
    for (let i = x; i < cells.length; i += cols) if (cells[i]) return false;
    return true;
  });
  const delays = new Array<number>(cols).fill(0);
  for (let start = 0; start < cols; start++) {
    if (blank[start]) continue;
    let end = start + 1;
    while (end < cols && !blank[end]) end++;
    for (let x = start; x < end; x++) delays[x] = (duration * (x - start)) / Math.max(1, end - start - 1);
    start = end;
  }
  return delays;
}

/**
 * Turns over the dots of a plot that change, on a canvas over its SVG. The
 * canvas shows only meanwhile. What the dots are is read from the SVG's paths.
 */
export class PlotTurns {
  /** Without a dot first. */
  private looks: Look[] = [{ className: '', opacity: 0 }];
  private shown: Drawing | null = null;
  private board: DotBoard;
  private frame = 0;

  constructor(
    private svg: SVGSVGElement,
    private canvas: HTMLCanvasElement,
    /** The color of dots that are off. */
    private off: Look,
  ) {
    this.board = new DotBoard(canvas);
  }

  private look({ className, opacity }: Look) {
    const at = this.looks.findIndex((look) => look.className === className && look.opacity === opacity);
    return at < 0 ? this.looks.push({ className, opacity }) - 1 : at;
  }

  private read(): Drawing {
    const { width, height } = this.svg.viewBox.baseVal;
    const [cols, rows] = [Math.round(width / PITCH), Math.round(height / PITCH)];
    const cells = new Uint8Array(cols * rows);
    const moving = new Map<number, Element>();
    for (const path of this.svg.querySelectorAll('[data-plot] path')) {
      const group = path.closest('[data-moving]');
      const className = (group ?? path).getAttribute('class') ?? '';
      const opacity = group ? 1 : Number(path.getAttribute('stroke-opacity') ?? 1);
      const look = this.look({ className, opacity });
      for (const [, x, y] of path.getAttribute('d')!.matchAll(/M([\d.]+) ([\d.]+)/g)) {
        const cell = Math.floor(Number(y) / PITCH) * cols + Math.floor(Number(x) / PITCH);
        cells[cell] = look;
        if (group) moving.set(cell, path);
      }
    }
    return { cols, rows, cells, moving };
  }

  /** On first view: from all dots off. `order` counts the plots that came into view together. */
  light(order: number, segmented: boolean) {
    const next = this.read();
    const off = this.look(this.off);
    this.shown = { ...next, cells: next.cells.map(() => off) };
    const delays = sweep(next.cells, next.cols, segmented ? SEGMENTS_LIGHT_UP : LIGHT_UP);
    this.turn(next, (x, y) => order * STAGGER + delays[x] + noise(x, y) * JITTER);
  }

  /** After a render: the dots that differ. Another width shows at once. */
  update() {
    const next = this.read();
    if (this.shown) this.turn(next, (x, y) => noise(x, y) * JITTER);
    else this.shown = next;
  }

  private turn(next: Drawing, delay: (x: number, y: number) => number) {
    const { board, canvas } = this;
    const last = this.shown!;
    this.shown = next;
    if (isStill() || last.cols !== next.cols || last.rows !== next.rows) {
      this.stop();
      return;
    }
    // While turning, new chevrons take over from those that left.
    board.shade = next.moving.size
      ? (_, x, y) => Number(next.moving.get(y * next.cols + x)?.getAttribute('stroke-opacity') ?? 1)
      : undefined;
    if (last.cells.every((look, i) => look === next.cells[i])) return;
    const now = performance.now();
    if (!this.frame) {
      canvas.hidden = false;
      board.resize(next.cols, next.rows, window.devicePixelRatio);
      board.set(last.cells, { now, delay, still: true });
    }
    const own = canvas.className;
    board.inks = this.looks.map(({ className, opacity }, i) => {
      if (!i) return {};
      canvas.className = className;
      return { color: getComputedStyle(canvas).color, opacity };
    });
    canvas.className = own;
    board.set(next.cells, { now, delay });
    board.draw(now);
    this.svg.style.visibility = 'hidden';
    if (!this.frame) this.frame = requestAnimationFrame(this.step);
  }

  private step = () => {
    // Motion can be turned off on the way.
    if (isStill()) {
      this.stop();
      return;
    }
    this.board.draw(performance.now());
    if (this.board.live) this.frame = requestAnimationFrame(this.step);
    else this.stop();
  };

  /** Shows the SVG again. */
  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.canvas.hidden = true;
    this.canvas.width = 0;
    this.svg.style.visibility = '';
  }
}
