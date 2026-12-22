import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  searchKeymap,
  searchPanelOpen,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from '@codemirror/search';
import { Annotation } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';

// A step has already counted up to the selection.
const matchNumber = Annotation.define<number>();

// CodeMirror's reverse search can pick an overlapping hit, and its forward
// search can repeat an empty hit. Step through the same cursor as the count.
function step(view: EditorView, backward: boolean) {
  const query = getSearchQuery(view.state);
  if (!searchPanelOpen(view.state) || !query.valid) return (backward ? findPrevious : findNext)(view);

  const { from, to } = view.state.selection.main;
  const cursor = query.getCursor(view.state);
  let first, last, target;
  let seen = 0;
  let index = 0;
  for (let hit = cursor.next(); !hit.done; hit = cursor.next()) {
    const match = hit.value;
    seen++;
    first ??= match;
    last = match;
    if (match.from === from && match.to === to) continue;
    if (backward) {
      if (match.to <= from) {
        target = match;
        index = seen;
      } else if (target) break;
    } else if (match.from >= to) {
      target = match;
      index = seen;
      break;
    }
  }
  target ??= backward ? last : first;
  if (!target) return false;
  const line = view.state.doc.lineAt(target.from);
  const excerpt = view.state.sliceDoc(Math.max(line.from, target.from - 30), Math.min(line.to, target.from + 60));
  view.dispatch({
    selection: { anchor: target.from, head: target.to },
    userEvent: 'select.search',
    annotations: matchNumber.of(index || (backward ? seen : 1)),
    scrollIntoView: true,
    effects: EditorView.announce.of(`Line ${line.number}, column ${target.from - line.from + 1}. ${excerpt}`),
  });
  const input = view.dom.querySelector<HTMLInputElement>('.cm-oodi-search [main-field]');
  if (input && input === view.root.activeElement) input.select();
  return true;
}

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
        next: () => void step(view, false),
        previous: () => void step(view, true),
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
          const index = update.transactions.length === 1 && update.transactions[0].annotation(matchNumber);
          if (index && !changed) result = `${index} of ${total}`;
          else updateResult(changed);
          for (const listener of listeners) listener();
        },
        destroy: () => show(handle, false),
      };
    },
  });
}
