import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  searchKeymap,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from '@codemirror/search';
import { Annotation } from '@codemirror/state';
import { EditorView, runScopeHandlers, type ViewUpdate } from '@codemirror/view';
import { findMatches, type Match, type Matches } from './searchMatches';
import { SearchScan } from './searchScan';

/** Texts up to this length are searched in place, within a few milliseconds. */
const IN_PLACE = 64 * 1024;

/** Find's own moves, unlike a selection the user has made since. */
const findMove = Annotation.define<boolean>();

type Move = 'first' | 'next' | 'previous';

/** The open panels' own stepping. */
const panels = new WeakMap<EditorView, SearchMatches>();

/**
 * The open panel's matches: the count, the first hit and the steps all use
 * one pass. In a large text that pass runs in a worker. Meanwhile the status
 * is blank, and moves wait their turn.
 */
class SearchMatches {
  private matches: Matches | null = null;
  /** The first match, known before the rest. */
  private first: Match | null = null;
  private moves: Move[] = [];
  private scan = new SearchScan();
  result = '';

  constructor(
    private view: EditorView,
    private changed: () => void,
  ) {
    this.search();
  }

  private search() {
    const { state } = this.view;
    const query = getSearchQuery(state);
    this.scan.cancel();
    this.matches = this.first = null;
    if (!query.valid) this.moves = [];
    // Moves still waiting can't run during an update, so they go on waiting.
    else if (state.doc.length <= IN_PLACE && !this.moves.length) this.matches = findMatches(query, state);
    else
      this.scan.start(
        query,
        state,
        (first) => {
          this.first = first;
          this.run();
        },
        (matches) => {
          this.matches = matches;
          this.describe();
          this.run();
          this.changed();
        },
      );
    this.describe();
  }

  private describe() {
    const { matches } = this;
    if (!matches) {
      this.result = '';
      return;
    }
    const number = matches.number(this.view.state.selection.main);
    if (number) this.result = `${number} of ${matches.total}`;
    else if (!matches.total) this.result = 'No matches';
    else this.result = matches.total === 1 ? '1 match' : `${matches.total} matches`;
  }

  /** Whether the count is still to come. */
  counting() {
    return !this.matches && getSearchQuery(this.view.state).valid;
  }

  update(update: ViewUpdate) {
    const before = getSearchQuery(update.startState);
    const query = getSearchQuery(update.state);
    // The replacement alone doesn't change the matches.
    const queried = !query.eq(withChange(before, { replace: query.replace }));
    // A newer query or selection wins over moves still waiting.
    if (queried || update.transactions.some((tr) => tr.selection && !tr.annotation(findMove))) this.moves = [];
    if (queried || update.docChanged) this.search();
    else if (update.selectionSet) this.describe();
    else if (query.eq(before)) return;
    this.changed();
  }

  /** Runs `move` now or, in order, once its match is known. Returns false if there is none. */
  move(move: Move) {
    if (this.matches && !this.matches.total) return false;
    this.moves.push(move);
    this.run();
    return true;
  }

  private run() {
    const { state } = this.view;
    let target: Match | null = null;
    let stepped = false;
    while (this.moves.length) {
      const move = this.moves[0];
      if (!this.matches && !(move === 'first' && this.first)) break;
      this.moves.shift();
      const match: Match | null =
        move === 'first'
          ? (this.first ?? this.matches!.first())
          : this.matches!.step(target ?? state.selection.main, move === 'previous');
      if (!match) continue;
      target = match;
      stepped = move !== 'first';
    }
    if (!target) return;
    const line = state.doc.lineAt(target.from);
    const excerpt = state.sliceDoc(Math.max(line.from, target.from - 30), Math.min(line.to, target.from + 60));
    this.view.dispatch({
      selection: { anchor: target.from, head: target.to },
      annotations: findMove.of(true),
      scrollIntoView: true,
      ...(stepped && {
        userEvent: 'select.search',
        effects: EditorView.announce.of(`Line ${line.number}, column ${target.from - line.from + 1}. ${excerpt}`),
      }),
    });
  }

  /** Finishes moves still waiting in place, ahead of a key or command that needs their selection. */
  settle() {
    if (!this.moves.length) return;
    const { state } = this.view;
    this.scan.cancel();
    this.matches = findMatches(getSearchQuery(state), state);
    this.describe();
    this.run();
    this.changed();
  }

  destroy() {
    this.moves = [];
    this.matches = null;
    this.scan.stop();
  }
}

function withChange(query: SearchQuery, change: SearchChange) {
  const { search, replace, caseSensitive, regexp, wholeWord, literal } = query;
  return new SearchQuery({ search, replace, caseSensitive, regexp, wholeWord, literal, ...change });
}

// CodeMirror's reverse search can pick an overlapping hit, and its forward
// search can repeat an empty hit. Step through the matches that are counted.
function step(view: EditorView, backward: boolean) {
  const panel = panels.get(view);
  if (!panel || !getSearchQuery(view.state).valid) return (backward ? findPrevious : findNext)(view);
  if (!panel.move(backward ? 'previous' : 'next')) return false;
  // Now rather than after a scan, so what's typed next replaces the query.
  const input = view.dom.querySelector<HTMLInputElement>('.cm-oodi-search [main-field]');
  if (input && input === view.root.activeElement) input.select();
  return true;
}

const settle = (view: EditorView) => panels.get(view)?.settle();

/** Keys that don't act on the selection: modifiers, more steps, and Escape, which closes Find. */
const WAITS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'F3', 'Escape']);

// What's typed or pasted in the text right after a step belongs at its match.
const settleFirst = EditorView.domEventObservers({
  keydown(event, view) {
    const steps = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'g';
    if (!steps && !WAITS.has(event.key)) settle(view);
  },
  paste: (_, view) => settle(view),
  cut: (_, view) => settle(view),
});

export const editorSearchKeys = searchKeymap.map((binding) =>
  binding.run === findNext
    ? { ...binding, run: (view: EditorView) => step(view, false), shift: (view: EditorView) => step(view, true) }
    : binding,
);

export interface SearchChange {
  search?: string;
  replace?: string;
  caseSensitive?: boolean;
  regexp?: boolean;
  wholeWord?: boolean;
}

/**
 * The open find and replace panel: `NativeEditor` renders `EditorSearch` into
 * `dom`. Its commands are here, so the component stays out of the lazy
 * CodeMirror chunk.
 */
export interface SearchPanelHandle {
  dom: HTMLElement;
  query(): SearchQuery;
  /** The status: blank for no valid query, and while `counting`. */
  result(): string;
  counting(): boolean;
  subscribe(listener: () => void): () => void;
  set(change: SearchChange): void;
  next(): void;
  previous(): void;
  selectAll(): void;
  replace(): void;
  replaceAll(): void;
  close(): void;
  /** Runs the editor's panel keys (Esc, Mod-f, Mod-g, F3); true if one ran. */
  key(event: KeyboardEvent): boolean;
}

/** CodeMirror's search, with a panel `show` fills: called with the panel on mount, `open` false on destroy. */
export function searchPanel(show: (handle: SearchPanelHandle, open: boolean) => void) {
  const panel = search({
    top: true,
    createPanel(view: EditorView) {
      const dom = document.createElement('div');
      dom.className = 'cm-oodi-search';
      const listeners = new Set<() => void>();
      const matches = new SearchMatches(view, () => {
        for (const listener of listeners) listener();
      });
      panels.set(view, matches);
      const settled = (command: (view: EditorView) => boolean) => () => {
        settle(view);
        command(view);
      };
      const handle: SearchPanelHandle = {
        dom,
        query: () => getSearchQuery(view.state),
        result: () => matches.result,
        counting: () => matches.counting(),
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set(change) {
          const query = getSearchQuery(view.state);
          const next = withChange(query, change);
          if (next.eq(query)) return;
          view.dispatch({ effects: setSearchQuery.of(next) });
          if (next.valid && change.replace === undefined) matches.move('first');
        },
        next: () => void step(view, false),
        previous: () => void step(view, true),
        selectAll: settled(selectMatches),
        replace: settled(replaceNext),
        replaceAll: settled(replaceAll),
        close: () => void closeSearchPanel(view),
        key: (event) => runScopeHandlers(view, event, 'search-panel'),
      };
      return {
        dom,
        top: true,
        mount: () => show(handle, true),
        update: (update) => matches.update(update),
        destroy() {
          matches.destroy();
          // A replacement panel is created first.
          if (panels.get(view) === matches) panels.delete(view);
          show(handle, false);
        },
      };
    },
  });
  return [settleFirst, panel];
}
