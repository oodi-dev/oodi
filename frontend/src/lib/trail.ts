/**
 * This tab's history as paths by router index, so Back can say where it goes.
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

const indexOf = (state: unknown) => (state as RouterState | null)?.idx ?? 0;

export class Trail {
  private paths: (string | null)[] = [];

  constructor(
    private storage: Pick<Storage, 'getItem' | 'setItem'>,
    private history: TrailHistory,
  ) {
    try {
      const saved = JSON.parse(storage.getItem(KEY) ?? '[]');
      if (Array.isArray(saved)) this.paths = saved.map((path) => (typeof path === 'string' ? path : null));
    } catch {
      // Back then goes up a level.
    }
  }

  private save() {
    try {
      this.storage.setItem(KEY, JSON.stringify(this.paths));
    } catch {
      // Only a reload would need it.
    }
  }

  /** Notes the entry shown; a push also forgets those ahead of it. */
  record(path: string, pushed: boolean) {
    const index = indexOf(this.history.state);
    while (this.paths.length < index) this.paths.push(null);
    this.paths[index] = path;
    if (pushed) this.paths.length = index + 1;
    this.save();
  }

  /** Where the browser's Back goes, if this tab knows. */
  previous(): string | null {
    const index = indexOf(this.history.state);
    return index > 0 ? (this.paths[index - 1] ?? null) : null;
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
    this.paths = [...above, path];
    this.save();
  }
}

let trail: Trail | undefined;
export const tabTrail = () => (trail ??= new Trail(sessionStorage, window.history));
