import { SearchQuery } from '@codemirror/search';
import { EditorState, Text } from '@codemirror/state';
import { findMatches } from './searchMatches';
import type { ScanReply, ScanRequest } from './searchScan';

const post = (reply: ScanReply, transfer: Transferable[] = []) => self.postMessage(reply, { transfer });

let doc = Text.empty;

self.onmessage = ({ data }: MessageEvent<ScanRequest>) => {
  if (data.text !== null) doc = Text.of(data.text.split('\n'));
  const { id, wordChars } = data;
  // Whole words depend on the language where the selection is.
  const state = EditorState.create({ doc, extensions: EditorState.languageData.of(() => [{ wordChars }]) });
  const { total, starts, ends } = findMatches(new SearchQuery(data.query), state, (first) => post({ id, first }));
  post({ id, total, starts, ends }, [starts.buffer, ends.buffer]);
};
