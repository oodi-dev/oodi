import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from '@codemirror/search';
import { runScopeHandlers, type EditorView } from '@codemirror/view';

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
  result(): string;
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
  return search({
    top: true,
    createPanel(view: EditorView) {
      const dom = document.createElement('div');
      dom.className = 'cm-oodi-search';
      const listeners = new Set<() => void>();
      let total = 0;
      let result = '';
      // Count without retaining a range per hit. On a move, stop at the selection.
      function updateResult(recount: boolean) {
        const query = getSearchQuery(view.state);
        if (!query.valid) {
          result = '';
          return;
        }
        const { from, to } = view.state.selection.main;
        let seen = 0;
        let current = 0;
        if (recount || from !== to || query.regexp) {
          const cursor = query.getCursor(view.state);
          for (let hit = cursor.next(); !hit.done; hit = cursor.next()) {
            seen++;
            if (hit.value.from === from && hit.value.to === to) current = seen;
            if (!recount && hit.value.from >= from) break;
          }
        }
        if (recount) total = seen;
        result = current
          ? `${current} of ${total}`
          : total === 0
            ? 'No matches'
            : total === 1
              ? '1 match'
              : `${total} matches`;
      }
      updateResult(true);
      const handle: SearchPanelHandle = {
        dom,
        query: () => getSearchQuery(view.state),
        result: () => result,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set(change) {
          const query = getSearchQuery(view.state);
          const next = new SearchQuery({
            search: query.search,
            replace: query.replace,
            caseSensitive: query.caseSensitive,
            regexp: query.regexp,
            wholeWord: query.wholeWord,
            literal: query.literal,
            ...change,
          });
          if (next.eq(query)) return;
          const first = next.valid && change.replace === undefined ? next.getCursor(view.state).next() : null;
          const selection = first && !first.done ? { anchor: first.value.from, head: first.value.to } : undefined;
          view.dispatch({ effects: setSearchQuery.of(next), selection, scrollIntoView: !!selection });
        },
        next: () => void findNext(view),
        previous: () => void findPrevious(view),
        selectAll: () => void selectMatches(view),
        replace: () => void replaceNext(view),
        replaceAll: () => void replaceAll(view),
        close: () => void closeSearchPanel(view),
        key: (event) => runScopeHandlers(view, event, 'search-panel'),
      };
      return {
        dom,
        top: true,
        mount: () => show(handle, true),
        update(update) {
          const changed =
            update.docChanged || update.transactions.some((tr) => tr.effects.some((e) => e.is(setSearchQuery)));
          if (!changed && !update.selectionSet) return;
          updateResult(changed);
          for (const listener of listeners) listener();
        },
        destroy: () => show(handle, false),
      };
    },
  });
}
