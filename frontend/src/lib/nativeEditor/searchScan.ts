import type { SearchQuery } from '@codemirror/search';
import type { EditorState, Text } from '@codemirror/state';
import { findMatches, Matches, type Match } from './searchMatches';

export interface ScanRequest {
  id: number;
  /** The text to search, or null for the one sent last. */
  text: string | null;
  query: Pick<SearchQuery, 'search' | 'caseSensitive' | 'literal' | 'regexp' | 'wholeWord'>;
  wordChars: string;
}

export type ScanReply =
  { id: number; first: Match } | { id: number; total: number; starts: Uint32Array; ends: Uint32Array };

/**
 * Finds a query's matches in a worker. One `cursor.next()` can search the
 * whole text, so slices between matches wouldn't keep the page responsive.
 */
export class SearchScan {
  private worker: Worker | null = null;
  /** The text the worker has. */
  private sent: Text | null = null;
  private id = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;

  /** Replaces any scan under way. `found` gets the first match early, `done` all of them. */
  start(query: SearchQuery, state: EditorState, found: (first: Match) => void, done: (matches: Matches) => void) {
    this.cancel();
    const id = this.id;
    // Keys already waiting go first, so a burst of edits copies the text once.
    this.timer = setTimeout(() => {
      const failed = () => {
        if (id !== this.id) return;
        this.stop();
        done(findMatches(query, state));
      };
      try {
        this.worker ??= new Worker(new URL('./searchWorker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }: MessageEvent<ScanReply>) => {
          if (data.id !== this.id) return;
          if ('first' in data) return found(data.first);
          this.busy = false;
          done(new Matches(data.total, data.starts, data.ends));
        };
        // Its script can be gone after an upgrade.
        this.worker.onerror = failed;
        const { search, caseSensitive, literal, regexp, wholeWord } = query;
        const request: ScanRequest = {
          id,
          text: this.sent === state.doc ? null : state.doc.toString(),
          query: { search, caseSensitive, literal, regexp, wholeWord },
          wordChars: state.languageDataAt<string>('wordChars', state.selection.main.head)[0] ?? '',
        };
        this.worker.postMessage(request);
        this.sent = state.doc;
        this.busy = true;
      } catch {
        failed();
      }
    });
  }

  /** Drops the scan under way. A busy worker can't be interrupted, only ended. */
  cancel() {
    if (this.busy) this.stop();
    clearTimeout(this.timer);
    this.id++;
  }

  /** Also frees the worker and its copy of the text. */
  stop() {
    clearTimeout(this.timer);
    this.id++;
    this.worker?.terminate();
    this.worker = null;
    this.sent = null;
    this.busy = false;
  }
}
