import { DotBoard, noise, type Ink, type PlainText, type Turn } from './dotBoard';
import { iconArt, type DotIcon, type DotMark } from './dotFont';
import { PITCH, UNLIT } from './dots';
import { DISPLAY_ROWS, labelArt, setPlainFont, plainFont, type DotLabel } from './dotText';
import {
  ring,
  rollFrame,
  stepRoll,
  stepsTo,
  type RingItem,
  type Roll,
  type WindowLabel,
  type WindowRoom,
} from './dotWindows';
import { isStill, watchMotion } from './motion';
import { FORCED_COLORS, onThemeChange } from './themeChange';

/** Inks of the display. With `BLOCK` added, the same on the selected block. */
const INK = { blank: 0, unlit: 1, text: 2, bright: 3, hover: 4, warning: 5, error: 6, success: 7, info: 8, teal: 9 };
const BLOCK = 16;
export type DotColor = 'text' | 'bright' | 'accent' | 'teal';
const COLORS: Record<DotColor, number> = { text: INK.text, bright: INK.bright, accent: INK.hover, teal: INK.teal };

const MARK_INKS: Partial<Record<DotMark, number>> = {
  attention: INK.warning,
  error: INK.error,
  info: INK.info,
  success: INK.success,
};
const inkOf = (mark: DotMark | null) => (mark && MARK_INKS[mark]) || INK.text;

/** What turns blue under the pointer. */
const lights = (ink: number) => ink === INK.text || ink === INK.bright;

/** How long the wave of a change takes to cross the display, and how unevenly, in ms. */
const WAVE = 320;
const WAVE_JITTER = 45;
/** A dot's turn to blue and back, and when it starts: later away from the pointer, in scattered order. */
const HOVER_FLIP = 140;
const HOVER_REACH = 160;
const HOVER_PACE = 4;
const HOVER_SCATTER = 130;
/** After a press, a change starts there. */
const PRESS_FOR = 1000;

/** A label or icon of the display, drawn where the element with its ID in `data-dot-part` is. */
export interface DotPart {
  label?: DotLabel;
  icon?: DotIcon;
  /** The element's width, in dots. */
  width: number;
  color?: DotColor;
  /** Colors swapped, on a solid block. */
  selected?: boolean;
  /** Turns blue under the pointer. */
  control?: boolean;
}

/** The windows in the middle. Their elements have `windowPart` of the window's ID in `data-dot-part`. */
export interface DotRing {
  /** The list they are of. In another list they don't roll. */
  list: string;
  ids: readonly string[];
  labels: readonly WindowLabel[];
  selected: number;
  room: WindowRoom;
  /** One that has the focus out of view. */
  focus: number | null;
}

export const windowPart = (id: string) => `window:${id}`;

interface Rolling extends Roll {
  ring: DotRing;
  /** The selection it left, until it is past it. There it shows a focused window too. */
  start: number | null;
  rings: Map<number, RingItem[]>;
  ringAt: (selected: number) => RingItem[];
  /** Turns that were under way as it started, by the dot's place, column and row in its name. */
  turns: Map<string, { from: number; to: number; start: number; span: number }>;
  last: number;
}

interface Picture {
  cells: Uint8Array;
  texts: PlainText[];
  block: [start: number, end: number];
}

const mod = (value: number, count: number) => ((value % count) + count) % count;

/**
 * Draws the parts of a `DotDisplay` on its board, and animates what changes.
 * It reads where the parts' elements are, so the page's layout places them.
 */
export class DotDisplayController {
  private parts = new Map<string, DotPart>();
  private ring: DotRing | null = null;
  /** The ring on the board, or that it rolls to. */
  private drawn: DotRing | null = null;
  private rolling: Rolling | null = null;
  private board: DotBoard | null = null;
  private host: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private queued = false;
  private frame = 0;
  private fresh = true;
  /** Where each ring's names go, as a hover changes only colors. */
  private layouts = new WeakMap<DotRing, RingItem[]>();
  private hover: string | null = null;
  /** Where the pointer is, in dots and on the screen. */
  private pointer = { x: 0, y: 0, clientX: NaN, clientY: NaN };
  /** The pointer moved since the roll started. */
  private pointed = false;
  private press = { x: 0, at: -Infinity };
  /** Text of the parts in the regular font, which a roll keeps. */
  private partTexts: PlainText[] = [];

  /** `restyled` runs after a change of fonts or colors. */
  attach(host: HTMLElement, canvas: HTMLCanvasElement, restyled: () => void) {
    this.host = host;
    this.canvas = canvas;
    this.board = new DotBoard(canvas);
    this.fresh = true;
    this.style();
    const restyle = () => {
      this.style();
      this.board!.redraw();
      this.schedule();
      restyled();
    };
    const stops = [
      onThemeChange(restyle),
      watchMotion(() => isStill() && this.finish()),
      () => document.fonts.removeEventListener('loadingdone', restyle),
    ];
    document.fonts.addEventListener('loadingdone', restyle);
    const listeners = {
      pointermove: this.onPointerMove,
      pointerleave: this.onPointerLeave,
      pointerdown: this.onPointerDown,
    };
    for (const [type, listener] of Object.entries(listeners)) host.addEventListener(type, listener as EventListener);
    return () => {
      stops.forEach((stop) => stop());
      for (const [type, listener] of Object.entries(listeners))
        host.removeEventListener(type, listener as EventListener);
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.rolling = null;
      this.board = this.host = this.canvas = null;
    };
  }

  resize(cols: number, ratio: number) {
    this.board?.resize(cols, DISPLAY_ROWS, ratio);
    this.fresh = true;
    this.schedule();
  }

  setPart(id: string, part: DotPart | null) {
    if (part) this.parts.set(id, part);
    else this.parts.delete(id);
    this.schedule();
  }

  setRing(ring: DotRing | null) {
    this.ring = ring;
    this.schedule();
  }

  /** Once, before the browser paints, however many parts changed. */
  private schedule() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.update();
    });
  }

  private style() {
    const canvas = this.canvas!;
    const tokens = getComputedStyle(document.documentElement);
    const token = (name: string) => tokens.getPropertyValue(name).trim();
    const weight = token('--oodi-font-weight') || '400';
    setPlainFont(`${weight} 14px ${token('--font-family-code') || 'monospace'}`);
    const color = (name: string) => token(`--color-${name}`);
    let normal: Record<keyof typeof INK, string | undefined>;
    let swapped: Partial<typeof normal>;
    let [back, swap] = [color('background-inverted'), token('--on-inverted-text')];
    if (matchMedia(FORCED_COLORS).matches) {
      const system = (name: string) => {
        canvas.style.color = name;
        return getComputedStyle(canvas).color;
      };
      const text = system('CanvasText');
      const hover = system('LinkText');
      [back, swap] = [text, system('Canvas')];
      canvas.style.color = '';
      normal = Object.fromEntries(Object.keys(INK).map((name) => [name, text])) as typeof normal;
      normal.hover = hover;
      swapped = {};
    } else {
      normal = {
        blank: undefined,
        unlit: color('text-primary'),
        text: color('text-primary'),
        bright: color('text-bright'),
        hover: color('text-accent'),
        warning: color('text-warning'),
        error: color('text-error'),
        success: color('text-success'),
        info: color('text-accent'),
        teal: color('text-teal'),
      };
      swapped = {
        warning: token('--on-inverted-warning'),
        error: token('--on-inverted-error'),
        success: token('--on-inverted-success'),
        info: token('--on-inverted-accent'),
      };
    }
    const inks: Ink[] = [];
    for (const [name, index] of Object.entries(INK) as [keyof typeof INK, number][]) {
      const opacity = name === 'unlit' ? UNLIT : 1;
      inks[index] = { color: name === 'blank' ? undefined : normal[name], opacity };
      inks[index + BLOCK] = { color: name === 'blank' ? undefined : (swapped[name] ?? swap), opacity, back };
    }
    this.board!.inks = inks;
    this.board!.font = plainFont();
    this.layouts = new WeakMap();
  }

  /** Where the element of each part starts, in dots. */
  private places() {
    const left = this.canvas!.getBoundingClientRect().left;
    const places = new Map<string, number>();
    for (const element of this.host!.querySelectorAll<HTMLElement>('[data-dot-part]'))
      places.set(element.dataset.dotPart!, Math.round((element.getBoundingClientRect().left - left) / PITCH));
    return places;
  }

  private blank(): Picture {
    const { cols } = this.board!;
    return { cells: new Uint8Array(cols * DISPLAY_ROWS).fill(INK.unlit), texts: [], block: [0, 0] };
  }

  private dot({ cells }: Picture, x: number, y: number, ink: number) {
    const { cols } = this.board!;
    if (x < 0 || x >= cols || y < 0 || y >= DISPLAY_ROWS) return;
    const i = y * cols + x;
    cells[i] = (cells[i] & BLOCK) | ink;
  }

  /** The colors swap in all rows but the first and the last. */
  private fill({ cells }: Picture, start: number, end: number) {
    const { cols } = this.board!;
    for (let y = 1; y < DISPLAY_ROWS - 1; y++)
      for (let x = Math.max(0, start); x < Math.min(cols, end); x++) cells[y * cols + x] |= BLOCK;
  }

  private text(picture: Picture, text: Pick<PlainText, 'text' | 'x' | 'width' | 'clip'>, ink: number, opacity = 1) {
    for (let x = text.x; x < text.x + text.width; x++)
      for (let y = 1; y < DISPLAY_ROWS - 1; y++) this.dot(picture, x, y, INK.blank);
    picture.texts.push({ ...text, ink, blockInk: INK.text + BLOCK, opacity });
  }

  private label(picture: Picture, x: number, label: DotLabel, ink: number, hover: boolean) {
    const { dots, marks, plain } = labelArt(label);
    const lit = (ink: number) => (hover && lights(ink) ? INK.hover : ink);
    for (const [dx, y] of dots) this.dot(picture, x + dx, y, lit(ink));
    for (const { mark, dots } of marks) for (const [dx, y] of dots) this.dot(picture, x + dx, y, lit(inkOf(mark)));
    if (plain) this.text(picture, { ...plain, x: x + plain.x }, lit(ink));
  }

  private layout(shown: DotRing) {
    let items = this.layouts.get(shown);
    if (!items) this.layouts.set(shown, (items = ring(shown.labels, shown.selected, shown.room, shown.focus)));
    return items;
  }

  /** The first column of the window under the pointer. */
  private hoveredAt(shown: DotRing | null) {
    return shown && this.layout(shown).find(({ index }) => windowPart(shown.ids[index]) === this.hover)?.x;
  }

  /** The parts, and the ring at rest. */
  private compose(hover = this.hover): Picture {
    const picture = this.blank();
    const places = this.places();
    for (const [id, { label, icon, width, color = 'text', selected, control }] of this.parts) {
      const x = places.get(id);
      if (x === undefined) continue;
      if (selected) this.fill(picture, x, x + width);
      const lit = control === true && !selected && hover === id;
      if (label) this.label(picture, x, label, COLORS[color], lit);
      if (icon) {
        const art = iconArt(icon);
        const ink = lit ? INK.hover : COLORS[color];
        const inset = (width - art.width) >> 1;
        const top = (DISPLAY_ROWS - art.width) >> 1;
        for (const [dx, y] of art.dots) this.dot(picture, x + inset + dx, top + y, ink);
      }
    }
    if (this.ring) {
      const { selected, ids } = this.ring;
      for (const item of this.layout(this.ring)) {
        const own = item.index === selected;
        if (own) {
          picture.block = [item.x, item.x + item.width];
          this.fill(picture, ...picture.block);
        }
        this.label(picture, item.x, item.label, INK.text, !own && hover === windowPart(ids[item.index]));
      }
    }
    return picture;
  }

  /** Shows what changed since the last time. */
  private update() {
    const { board, ring } = this;
    if (!board || !this.host || !board.cols) return;
    const still = this.fresh || isStill();
    const drawn = this.drawn;
    this.drawn = ring;
    // One that moved away from the pointer goes back to gray.
    if (this.hover?.startsWith(windowPart('')) && this.hoveredAt(drawn) !== this.hoveredAt(ring)) this.hover = null;
    if (still) this.rolling = null;
    else if (this.rolling) this.redirect(this.rolling, ring);
    else if (drawn && ring && this.canRoll(drawn, ring)) this.startRoll(drawn, ring);
    this.fresh = false;
    this.show(still);
  }

  private canRoll(from: DotRing, to: DotRing) {
    const target = to.ids[to.selected];
    return (
      from.list === to.list &&
      from.ids[from.selected] !== target &&
      from.ids.includes(target) &&
      to.ids.includes(from.ids[from.selected])
    );
  }

  /** The names roll as they were. What else changed turns over once they have arrived. */
  private startRoll(from: DotRing, to: DotRing) {
    const board = this.board!;
    const now = performance.now();
    const at = from.selected;
    // It leaves from what shows, also a window that only the focus brought into view.
    const rings = new Map([[at, this.layout(from)]]);
    const ringAt = (selected: number) => {
      let items = rings.get(selected);
      if (!items) {
        items = ring(from.labels, mod(selected, from.labels.length), from.room);
        rings.set(selected, items);
      }
      return items;
    };
    // Blue dots go back to gray on the way.
    const current = this.ring;
    this.ring = from;
    board.set(this.compose(null).cells, {
      now,
      span: HOVER_FLIP,
      delay: (x, y) => noise(x, y) * HOVER_SCATTER,
      range: [from.room.left, from.room.right],
    });
    this.ring = current;
    const turns: Rolling['turns'] = new Map();
    for (const { x, slot, label } of ringAt(at)) {
      const { dots, marks } = labelArt(label);
      for (const [dx, y] of [dots, ...marks.map(({ dots }) => dots)].flat()) {
        const turn = board.turnAt(y * board.cols + x + dx, now);
        if (turn) turns.set(`${at + slot} ${dx} ${y}`, turn);
      }
    }
    this.rolling = { spot: at, goal: at, speed: 0, ring: from, start: at, rings, ringAt, turns, last: now };
    this.pointed = false;
    if (this.hover?.startsWith(windowPart(''))) this.hover = null;
    this.redirect(this.rolling, to);
  }

  /** Heads for the window now selected, from where it is and as fast as it moves. */
  private redirect(rolling: Rolling, to: DotRing | null) {
    const { ids, labels, list, room } = rolling.ring;
    const target = to ? ids.indexOf(to.ids[to.selected]) : -1;
    if (!to || to.list !== list || target < 0 || to.room.middle !== room.middle) {
      this.rolling = null;
      return;
    }
    const at = mod(rolling.goal, ids.length);
    // A neighbor goes on from its own side.
    const slot = ring(labels, at, room).find(({ index }) => index === target)?.slot;
    rolling.goal += slot ?? stepsTo(ids.length, at, target);
  }

  private show(still: boolean) {
    const board = this.board!;
    const now = performance.now();
    const { cells, texts, block } = this.compose();
    const pressed = now - this.press.at < PRESS_FOR ? this.press.x : null;
    let origin = pressed ?? board.cols;
    if (pressed === null)
      for (let i = 0; i < cells.length; i++)
        if (cells[i] !== board.target(i)) origin = Math.min(origin, i % board.cols);
    const pace = Math.min(0.75, WAVE / board.cols);
    const delay = (x: number, y: number) => Math.abs(x - origin) * pace + noise(x, y) * WAVE_JITTER;
    this.set({ cells, texts, block }, { now, delay, still });
  }

  private set(
    { cells, texts, block }: Picture,
    change: { now: number; delay: (x: number, y: number) => number; span?: number; still?: boolean },
  ) {
    const board = this.board!;
    if (this.rolling) {
      const { left, right } = this.rolling.ring.room;
      board.set(cells, { ...change, range: [0, left] });
      board.set(cells, { ...change, range: [right, board.cols] });
      this.partTexts = texts.filter(({ x }) => x < left || x >= right);
      this.drawRoll(change.now);
    } else {
      board.put(cells, [0, 0], new Map());
      board.set(cells, change);
      board.write(texts, block);
    }
    board.draw(change.now);
    this.run();
  }

  private run() {
    if (!this.frame && (this.rolling || this.board!.live)) this.frame = requestAnimationFrame(this.step);
  }

  private step = () => {
    this.frame = 0;
    const board = this.board;
    if (!board) return;
    const now = performance.now();
    const { rolling } = this;
    if (rolling) {
      const moving = stepRoll(rolling, Math.min(now - rolling.last, 50) / 1000);
      rolling.last = now;
      if (rolling.start !== null && Math.abs(rolling.spot - rolling.start) >= 1) {
        rolling.rings.delete(rolling.start);
        rolling.start = null;
      }
      if (!moving) {
        // On the selected window, without a jump. Then whatever else changed.
        this.drawRoll(now);
        this.rolling = null;
        if (this.pointed) this.aim();
        this.show(false);
        return;
      }
      this.drawRoll(now);
    }
    board.draw(now);
    this.run();
  };

  /** The names between two windows, where the roll is now. */
  private drawRoll(now: number) {
    const board = this.board!;
    const { ring, ringAt, spot, turns } = this.rolling!;
    const { left, right } = ring.room;
    const { names, block } = rollFrame(ringAt, spot);
    const picture = this.blank();
    this.fill(picture, ...block);
    const given = new Map<number, Turn>();
    for (const name of names) {
      for (const text of name.plain)
        this.text(picture, { ...text, x: name.x + text.x, clip: [left, right] }, INK.text, text.opacity);
      for (const { x, y, mark, off } of name.dots) {
        const at = name.x + x;
        if (at < left || at >= right || off >= 1) continue;
        const cell = y * board.cols + at;
        const back = picture.cells[cell] & BLOCK;
        this.dot(picture, at, y, inkOf(mark));
        given.delete(cell);
        if (off > 0) given.set(cell, [back | (off < 0.5 ? inkOf(mark) : INK.unlit), off]);
        else if (turns.size && !back) {
          const turn = turns.get(`${name.place} ${x} ${y}`);
          const done = turn ? (now - turn.start) / turn.span : 1;
          if (turn && done < 1) given.set(cell, [done < 0.5 ? turn.from : turn.to, Math.max(0, done)]);
        }
      }
    }
    board.put(picture.cells, [left, right], given);
    board.write([...this.partTexts, ...picture.texts], block);
  }

  /** Ends all motion where it leads. */
  private finish() {
    if (!this.board) return;
    this.rolling = null;
    this.show(true);
  }

  private toDots(event: PointerEvent) {
    const { left, top } = this.canvas!.getBoundingClientRect();
    return { x: (event.clientX - left) / PITCH, y: (event.clientY - top) / PITCH };
  }

  /** Turns to blue what is under the pointer, and back what was. It draws only the dots that change. */
  private aim() {
    const { clientX, clientY } = this.pointer;
    const under = Number.isNaN(clientX) ? null : document.elementFromPoint(clientX, clientY);
    const element = this.host!.contains(under) ? under!.closest<HTMLElement>('[data-dot-part]') : null;
    const id = element?.dataset.dotPart ?? null;
    const next = id && (this.parts.get(id)?.control || id.startsWith(windowPart(''))) ? id : null;
    // Names on the move stay gray.
    if (next === this.hover || (this.rolling && next?.startsWith(windowPart('')))) return false;
    this.hover = next;
    return true;
  }

  private light() {
    if (!this.board?.cols) return;
    const { x: px, y: py } = this.pointer;
    const board = this.board;
    const picture = this.compose();
    this.set(picture, {
      now: performance.now(),
      span: HOVER_FLIP,
      still: isStill(),
      delay: (x, y) => {
        const scatter = noise(x, y) * HOVER_SCATTER;
        const lit = picture.cells[y * board.cols + x] === INK.hover;
        return lit ? Math.min(Math.hypot(x - px, y - py) * HOVER_PACE, HOVER_REACH) + scatter : scatter;
      },
    });
  }

  private onPointerMove = (event: PointerEvent) => {
    // Browsers also send one when the page moves under a pointer that rests.
    const { clientX, clientY, pointerType } = event;
    if (pointerType === 'touch' || (clientX === this.pointer.clientX && clientY === this.pointer.clientY)) return;
    this.pointer = { ...this.toDots(event), clientX, clientY };
    this.pointed = true;
    if (this.aim()) this.light();
  };

  private onPointerLeave = () => {
    this.pointer = { x: 0, y: 0, clientX: NaN, clientY: NaN };
    if (this.aim()) this.light();
  };

  private onPointerDown = (event: PointerEvent) => {
    this.press = { x: Math.round(this.toDots(event).x), at: performance.now() };
  };
}
