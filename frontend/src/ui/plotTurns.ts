import { DotBoard, noise } from './dotBoard';
import { PITCH } from './dots';
import { isStill } from './motion';

/** The most that dots turning together differ by, in ms. */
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

  /** After a render: the dots that differ. Another width shows at once. */
  update() {
    const next = this.read();
    if (this.shown) this.turn(next);
    else this.shown = next;
  }

  private turn(next: Drawing) {
    const { board, canvas } = this;
    const delay = (x: number, y: number) => noise(x, y) * JITTER;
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
