/**
 * The router's history, one step at a time. The browser goes back a moment after it is asked to. A place
 * pushed in between would be the one it leaves, so whatever comes in that time waits for it, however long.
 */
import { UNSAFE_createBrowserHistory as createBrowserHistory, type NavigateFunction } from 'react-router-dom';
import { FIND } from './phonePlaces';
import { tabTrail } from './trail';

/**
 * What a phone shows over a place, such as Settings or Find, is an entry of its own in the browser's
 * history, with the place's address. So Back, a swipe, and Android's Back close it first.
 */
export interface Level {
  name: string;
  /** The router key of the place under it. */
  place: string;
}

export interface Entry {
  key?: string;
  idx?: number;
  usr?: { level?: Level } | null;
}

/** From the browser, as the router's state can be a render behind. */
export const entryNow = () => window.history.state as Entry | null;
export const levelNow = () => entryNow()?.usr?.level;
/** The place's key, also under a level. The router calls an entry without a key `default`. */
export const placeNow = () => levelNow()?.place ?? entryNow()?.key ?? 'default';

type History = Pick<
  ReturnType<typeof createBrowserHistory>,
  'push' | 'replace' | 'go' | 'listen' | 'action' | 'location' | 'createHref' | 'createURL' | 'encodeLocation'
>;

interface Browser {
  place: () => string;
  /** It answers only where it has an entry to go to. */
  canGoBack: () => boolean;
  /** Nothing shows for the entry it came to, so it goes on. */
  passes: () => boolean;
}

interface Waiting {
  run: () => void;
  /** The place whose address it corrects. */
  corrects?: string;
}

export class Steps {
  private waiting: Waiting[] = [];
  /** The browser is still going to another entry. */
  private going = false;

  /** Runs `run` where the browser is going to, or at once. */
  after(run: () => void) {
    if (this.going) this.waiting.push({ run });
    else run();
  }

  private arrive() {
    this.going = false;
    // One of them may go on.
    while (!this.going && this.waiting.length) this.waiting.shift()!.run();
  }

  over(history: History, { place, canGoBack, passes }: Browser): History {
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
          if (update.action === 'POP' && passes() && canGoBack()) {
            // Before what waits, or a second Back would only leave this entry.
            this.going = true;
            history.go(-1);
            return;
          }
          heard(update);
          if (update.action === 'POP') this.arrive();
        }),
      push: (to, state) => this.after(() => history.push(to, state)),
      replace: (to, state) => {
        if (!this.going) return history.replace(to, state);
        // It is for the place that asks, which the browser may be leaving. The last one counts.
        const corrects = place();
        const run = () => {
          if (place() === corrects) history.replace(to, state);
        };
        const earlier = this.waiting.find((item) => item.corrects === corrects);
        if (earlier) earlier.run = run;
        else this.waiting.push({ run, corrects });
      },
      go: (delta) =>
        this.after(() => {
          this.going = delta < 0 && canGoBack();
          history.go(delta);
        }),
    };
  }
}

/** Notes the entry shown. */
export const noteStep = (path: string, pushed: boolean) =>
  tabTrail().record(levelNow()?.name === 'find' ? path + FIND : path, pushed);

export const steps = new Steps();

/** Goes back from the place, or up to `up` where this tab knows of none before it. */
export function leavePlace(navigate: NavigateFunction, up: string) {
  steps.after(() => {
    // What was over it may not have left yet.
    if (levelNow()) navigate(-1);
    steps.after(() => (tabTrail().previous() === null ? navigate(up, { replace: true }) : navigate(-1)));
  });
}

export const tabHistory = (passes: () => boolean) => {
  const history = createBrowserHistory({ v5Compat: true });
  const { push, replace } = history;
  // Here too, as of two at once only the last renders.
  const note = (pushed: boolean) => noteStep(window.location.pathname + window.location.search, pushed);
  history.push = (to, state) => {
    push(to, state);
    note(true);
  };
  history.replace = (to, state) => {
    replace(to, state);
    note(false);
  };
  // Not in every browser.
  const { navigation } = window as { navigation?: { canGoBack: boolean } };
  return steps.over(history, {
    place: placeNow,
    canGoBack: () => navigation?.canGoBack ?? (entryNow()?.idx ?? 0) > 0,
    passes,
  });
};
