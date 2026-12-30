/**
 * This tab's history by router index, so Back can say where it goes.
 * In sessionStorage, as `history.state` outlives a reload too.
 */

const KEY = 'oodi-trail';

interface RouterState {
  usr: unknown;
  key: string;
  idx: number;
}

export interface TrailHistory {
  state: unknown;
  replaceState(state: unknown, unused: string, url: string): void;
  pushState(state: unknown, unused: string, url: string): void;
}

/** An entry, with what its address doesn't say. */
export interface TrailEntry {
  path: string;
  /** The pane a window showed. */
  pane?: string;
}

const isEntry = (value: unknown): value is TrailEntry => typeof (value as TrailEntry | null)?.path === 'string';

const indexOf = (state: unknown) => (state as RouterState | null)?.idx ?? 0;

export class Trail {
  private entries: (TrailEntry | null)[] = [];

  constructor(
    private storage: Pick<Storage, 'getItem' | 'setItem'>,
    private history: TrailHistory,
  ) {
    try {
      const saved = JSON.parse(storage.getItem(KEY) ?? '[]');
      if (Array.isArray(saved)) this.entries = saved.map((entry) => (isEntry(entry) ? entry : null));
    } catch {
      // Back then goes up a level.
    }
  }

  private save() {
    try {
      this.storage.setItem(KEY, JSON.stringify(this.entries));
    } catch {
      // Only a reload would need it.
    }
  }

  /** Notes the entry shown; a push also forgets those ahead of it. */
  record(path: string, pushed: boolean) {
    const index = indexOf(this.history.state);
    while (this.entries.length < index) this.entries.push(null);
    const same = this.entries[index]?.path === path && !pushed;
    if (!same) this.entries[index] = { path };
    if (pushed) this.entries.length = index + 1;
    this.save();
  }

  /** The pane that the entry shown had, and what it has now. */
  get pane(): string | undefined {
    return this.entries[indexOf(this.history.state)]?.pane;
  }

  set pane(pane: string | undefined) {
    const entry = this.entries[indexOf(this.history.state)];
    if (!entry || entry.pane === pane) return;
    entry.pane = pane;
    this.save();
  }

  /** Distance back to the nearest matching entry, without crossing an unknown one. */
  stepsBackTo(matches: (path: string) => boolean): number {
    const index = indexOf(this.history.state);
    for (let i = index - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (!entry) break;
      if (matches(entry.path)) return index - i;
    }
    return 0;
  }

  /** Where the browser's Back goes, if this tab knows. */
  previous(): TrailEntry | null {
    const index = indexOf(this.history.state);
    return index > 0 ? (this.entries[index - 1] ?? null) : null;
  }

  /**
   * Puts the levels above a page the tab opened with under it, highest first, so Back, a swipe,
   * and Android's Back go up. The router keeps its entry, and sees the others when one is shown.
   */
  seed(above: string[], path: string) {
    const current = this.history.state as RouterState | null;
    if (!above.length || indexOf(current) > 0) return;
    const entry = (idx: number): RouterState => ({ usr: null, key: Math.random().toString(36).slice(2, 10), idx });
    above.forEach((up, idx) =>
      idx ? this.history.pushState(entry(idx), '', up) : this.history.replaceState(entry(idx), '', up),
    );
    // The router calls an entry without a key `default`. What a page keeps is found by it.
    const kept = { usr: null, ...current, key: current?.key ?? 'default', idx: above.length };
    this.history.pushState(kept, '', path);
    // Its window may have shown before the levels were known.
    this.entries = [...above.map((path) => ({ path })), { ...this.entries[0], path }];
    this.save();
  }
}

let trail: Trail | undefined;
export const tabTrail = () => (trail ??= new Trail(sessionStorage, window.history));
