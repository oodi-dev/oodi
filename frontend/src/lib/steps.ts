/**
 * The router's history, one step at a time. The browser goes back a moment after it is asked to. A place
 * pushed in between would be the one it leaves, so whatever comes in that time waits for it.
 */
import { UNSAFE_createBrowserHistory as createBrowserHistory } from 'react-router-dom';

/** The browser always answers where it has an entry to go to. Without one, taps must still work. */
const LOST_MS = 2000;

type History = Pick<
  ReturnType<typeof createBrowserHistory>,
  'push' | 'replace' | 'go' | 'listen' | 'action' | 'location' | 'createHref' | 'createURL' | 'encodeLocation'
>;

export class Steps {
  private waiting: { run: () => void; push: boolean }[] = [];
  private lost: ReturnType<typeof setTimeout> | undefined;

  constructor(private lostMs = LOST_MS) {}

  /** The browser is still going to another entry. */
  get going() {
    return this.lost !== undefined;
  }

  /** Runs `run` where the browser is going to, or at once. `push` if it opens another place. */
  after(run: () => void, push = false) {
    if (this.going) this.waiting.push({ run, push });
    else run();
  }

  private arrive() {
    clearTimeout(this.lost);
    this.lost = undefined;
    // One of them may go on.
    while (!this.going && this.waiting.length) this.waiting.shift()!.run();
  }

  over(history: History): History {
    const go = (delta: number) => {
      this.lost = setTimeout(() => this.arrive(), this.lostMs);
      history.go(delta);
    };
    return {
      get action() {
        return history.action;
      },
      get location() {
        return history.location;
      },
      createHref: (to) => history.createHref(to),
      createURL: (to) => history.createURL(to),
      encodeLocation: (to) => history.encodeLocation(to),
      listen: (heard) =>
        history.listen((update) => {
          heard(update);
          if (update.action === 'POP') this.arrive();
        }),
      push: (to, state) => this.after(() => history.push(to, state), true),
      replace: (to, state) => {
        // The page that corrects its address is the one being left for the push.
        if (this.waiting.some(({ push }) => push)) return;
        this.after(() => history.replace(to, state));
      },
      go: (delta) => this.after(() => go(delta)),
    };
  }
}

export const steps = new Steps();
export const tabHistory = () => steps.over(createBrowserHistory({ v5Compat: true }));
