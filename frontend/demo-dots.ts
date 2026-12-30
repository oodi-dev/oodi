/**
 * For `docs-demos.ts`: rrweb leaves canvases blank, so while it records, an SVG over each canvas of
 * dots shows the same. Other canvases stay blank.
 */
import type { DotBoard } from './src/ui/dotBoard';

/** At most this often, in ms, while dots turn. */
export const EVERY = 80;

/** Dots with the same look share a path. */
type Look = { color: string; opacity: number; width?: number };

/**
 * Runs in the page, before it shows any dots. Dots can't be searched for names, so a canvas whose text
 * matches a `banned` pattern stays blank, and `window.demoDotsBlank` counts it.
 */
export async function mirrorDots({ every, banned }: { every: number; banned: string[] }) {
  const { DotBoard } = (await import('/src/ui/dotBoard.ts' as string)) as { DotBoard: { prototype: DotBoard } };
  const page = window as unknown as { demoDotsBlank: number };
  page.demoDotsBlank = 0;
  const secrets = banned.map((pattern) => new RegExp(pattern));
  const NS = 'http://www.w3.org/2000/svg';
  const make = (name: string, attributes: Record<string, string | number>) => {
    const element = document.createElementNS(NS, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    return element;
  };
  const round = (value: number) => Math.round(value * 100) / 100;

  /** Takes the drawing calls of `DotBoard`, as shapes for an SVG. */
  class Shapes {
    fillStyle = '';
    globalAlpha = 1;
    font = '';
    textBaseline = '';
    private backs = new Map<string, string[]>();
    private dots = new Map<string, { look: Look; rows: Map<number, number[]> }>();
    private turning = new Map<string, { look: Look; paths: string[] }>();
    private texts: Element[] = [];
    private arcs: [x: number, y: number, radius: number][] = [];
    private ellipse_: string | null = null;
    private clipped: number[] = [];

    constructor(
      private width: number,
      private height: number,
      private ratio: number,
    ) {}
    clearRect() {}
    save() {}
    restore() {}
    clip() {}
    scale() {}
    moveTo() {}
    beginPath() {
      this.arcs = [];
      this.ellipse_ = null;
    }
    fillRect(x: number, y: number, width: number, height: number) {
      const rects = this.backs.get(this.fillStyle) ?? [];
      this.backs.set(this.fillStyle, rects);
      const { ratio } = this;
      const [left, right] = [round(x / ratio), round((x + width) / ratio)];
      const [top, down] = [round(y / ratio), round(height / ratio)];
      const last = rects.at(-1)?.match(/^M(\S+) (\S+)H(\S+)(v.*)H\S+z$/);
      const end = `v${down}`;
      if (last && Number(last[2]) === top && Number(last[3]) === left && last[4] === end)
        rects[rects.length - 1] = `M${last[1]} ${top}H${right}${end}H${last[1]}z`;
      else rects.push(`M${left} ${top}H${right}${end}H${left}z`);
    }
    arc(x: number, y: number, radius: number) {
      this.arcs.push([x / this.ratio, y / this.ratio, radius / this.ratio]);
    }
    ellipse(x: number, y: number, a: number, b: number, angle: number) {
      const { ratio } = this;
      const [cx, cy] = [x / ratio, y / ratio];
      const [dx, dy] = [(Math.cos(angle) * a) / ratio, (Math.sin(angle) * a) / ratio];
      const arc = `${round(a / ratio)} ${round(b / ratio)} ${round((angle * 180) / Math.PI)} 0 1`;
      const [from, to] = [`${round(cx - dx)} ${round(cy - dy)}`, `${round(cx + dx)} ${round(cy + dy)}`];
      this.ellipse_ = `M${from}A${arc} ${to}A${arc} ${from}`;
    }
    rect(x: number, _y: number, width: number) {
      this.clipped = [x / this.ratio, width / this.ratio];
    }
    fill() {
      if (this.ellipse_) {
        const look = { color: this.fillStyle, opacity: Math.round(this.globalAlpha * 10) / 10 };
        const key = JSON.stringify(look);
        const group = this.turning.get(key) ?? { look, paths: [] };
        this.turning.set(key, group);
        group.paths.push(this.ellipse_);
        return;
      }
      if (!this.arcs.length) return;
      const look = { color: this.fillStyle, opacity: round(this.globalAlpha), width: round(2 * this.arcs[0][2]) };
      const key = JSON.stringify(look);
      const group = this.dots.get(key) ?? { look, rows: new Map<number, number[]>() };
      this.dots.set(key, group);
      for (const [x, y] of this.arcs) {
        const row = group.rows.get(round(y)) ?? [];
        group.rows.set(round(y), row);
        row.push(round(x));
      }
    }
    fillText(text: string, x: number, y: number) {
      const [left, width] = this.clipped.map(round);
      const box = make('svg', { x: left, width, height: this.height, viewBox: `${left} 0 ${width} ${this.height}` });
      const label = make('text', {
        x: round(x),
        y: round(y),
        fill: this.fillStyle,
        'fill-opacity': round(this.globalAlpha),
        'dominant-baseline': 'central',
        style: `font: ${this.font}; white-space: pre`,
      });
      // rrweb masks it, as all text.
      label.textContent = text;
      box.append(label);
      this.texts.push(box);
    }
    elements(): Element[] {
      const PITCH = 3;
      // A run of dots is a dashed line.
      const line = (y: number, xs: number[]) => {
        xs.sort((a, b) => a - b);
        let path = '';
        for (let i = 0; i < xs.length; ) {
          let end = i;
          while (end + 1 < xs.length && Math.abs(xs[end + 1] - xs[end] - PITCH) < 0.1) end++;
          path += `M${xs[i]} ${y}h${round(xs[end] - xs[i] + 0.01)}`;
          i = end + 1;
        }
        return path;
      };
      return [
        ...[...this.backs].map(([fill, rects]) => make('path', { fill, d: rects.join('') })),
        ...[...this.dots.values()].map(({ look, rows }) =>
          make('path', {
            fill: 'none',
            stroke: look.color,
            'stroke-opacity': look.opacity,
            'stroke-width': look.width!,
            'stroke-linecap': 'round',
            'stroke-dasharray': `.001 ${PITCH - 0.001}`,
            d: [...rows].map(([y, xs]) => line(y, xs)).join(''),
          }),
        ),
        ...[...this.turning.values()].map(({ look, paths }) =>
          make('path', { fill: look.color, 'fill-opacity': look.opacity, d: paths.join('') }),
        ),
        ...this.texts,
      ];
    }
  }

  const mirrors = new WeakMap<HTMLCanvasElement, SVGElement>();
  const show = (board: DotBoard, canvas: HTMLCanvasElement) => {
    const mirror = mirrors.get(canvas);
    if (canvas.hidden || !canvas.isConnected || !canvas.width) {
      mirror?.remove();
      return;
    }
    if (secrets.some((secret) => secret.test(canvas.parentElement!.textContent ?? ''))) {
      page.demoDotsBlank++;
      mirror?.remove();
      return;
    }
    const [width, height] = [board.cols * 3, board.rows * 3];
    const shapes = new Shapes(width, height, canvas.width / width);
    // A copy, so that the board still draws its own changes.
    const copy = Object.assign(Object.create(DotBoard.prototype), board, {
      canvas: { width: canvas.width, height: canvas.height, getContext: () => shapes },
      from: (board as unknown as { from: Uint8Array }).from.slice(),
      turning: new Set((board as unknown as { turning: Set<number> }).turning),
      changed: new Set(),
      stale: true,
    }) as DotBoard;
    copy.draw(performance.now());
    const svg = mirror ?? make('svg', { 'aria-hidden': 'true', 'data-demo-dots': '', preserveAspectRatio: 'none' });
    mirrors.set(canvas, svg as SVGElement);
    svg.setAttribute('class', canvas.className);
    svg.setAttribute('style', canvas.style.cssText);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.replaceChildren(...shapes.elements());
    if (canvas.nextSibling !== svg) canvas.after(svg);
  };

  const waiting = new Map<HTMLCanvasElement, DotBoard>();
  let last = -Infinity;
  const showAll = () => {
    last = performance.now();
    const all = [...waiting];
    waiting.clear();
    for (const [canvas, board] of all) show(board, canvas);
  };
  const draw = DotBoard.prototype.draw;
  DotBoard.prototype.draw = function (now) {
    draw.call(this, now);
    const { canvas } = this as unknown as { canvas: HTMLCanvasElement | object };
    if (!(canvas instanceof HTMLCanvasElement)) return;
    if (!waiting.size) setTimeout(showAll, Math.max(0, last + every - performance.now()));
    waiting.set(canvas, this);
  };
  // A progress plot hides its canvas once its dots rest.
  new MutationObserver((records) => {
    for (const { target } of records)
      if (target instanceof HTMLCanvasElement && target.hidden) mirrors.get(target)?.remove();
  }).observe(document, { subtree: true, attributeFilter: ['hidden'] });
}
