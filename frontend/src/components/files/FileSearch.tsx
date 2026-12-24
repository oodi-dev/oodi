import { ViewerPanel, ViewerRow } from '@/ui/Viewer';
import { Text } from '@/ui/Text';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Search, File, FileText } from 'lucide-react';
import { TextInput } from '@/ui/Field';
import { SegmentedControl } from '@/ui/SegmentedControl';
import { Spinner } from '@/ui/Spinner';
import { Placeholder } from './Placeholder';
import { ScrollArea } from '@/ui/ScrollArea';
import { useFileStore } from '@/state/fileStore';
import { FileConnectionError } from '@/hooks/useFileSocket';

import {
  searchFiles,
  type FileSearchResponse,
  type ContentSearchResponse,
  type FileSearchResult,
  type SearchResult,
  type ServerFileMessage,
} from '@/protocol/file-messages';

const toolGuidance = new Set([
  'File search needs fd (`winget install sharkdp.fd`)',
  'File search needs fd or find. Install fd on the server.',
  'Content search needs ripgrep (rg) or grep. Install one on the server.',
]);

type SearchStatus = 'idle' | 'loading' | 'complete' | 'partial' | 'disconnected' | { error: string };

interface FileSearchProps {
  connected: boolean;
  fileSend: (type: string, payload: Record<string, unknown>) => Promise<ServerFileMessage>;
  currentPath: string;
  focusedIndex: number;
  /** A result was tapped or clicked. */
  onPreview?: () => void;
}

export function FileSearch({ connected, fileSend, currentPath, focusedIndex, onPreview }: FileSearchProps) {
  const searchMode = useFileStore((s) => s.searchMode);
  const searchQuery = useFileStore((s) => s.searchQuery);
  const searchResults = useFileStore((s) => s.searchResults);
  const contentSearchResults = useFileStore((s) => s.contentSearchResults);
  const store = useFileStore;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<SearchStatus>('idle');

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  useLayoutEffect(() => {
    setStatus('idle');
    if (!searchQuery.trim()) return;
    if (!connected) {
      setStatus('disconnected');
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setStatus('loading');
      const request = { query: searchQuery, path: '.', root: currentPath };
      try {
        if (searchMode === 'files') {
          const send = async (payload: Record<string, unknown>) =>
            (await fileSend('search_files', payload)).payload as unknown as FileSearchResponse;
          let refresh: Promise<FileSearchResponse> | undefined;
          const response = await searchFiles(send, request, (fresh) => {
            refresh = fresh;
          });
          if (!cancelled) store.setState({ searchResults: response.results });
          const fresh = await refresh;
          if (cancelled) return;
          if (fresh) store.setState({ searchResults: fresh.results });
          setStatus('complete');
        } else {
          const resp = await fileSend('search_content', request);
          if (cancelled) return;
          const payload = resp.payload as unknown as ContentSearchResponse;
          store.setState({ contentSearchResults: payload.results });
          setStatus(payload.partial ? 'partial' : 'complete');
        }
      } catch (error) {
        if (cancelled) return;
        if (error instanceof FileConnectionError) {
          setStatus('disconnected');
        } else if (error instanceof Error && toolGuidance.has(error.message)) {
          setStatus({ error: error.message });
        } else {
          setStatus({
            error:
              searchMode === 'content'
                ? 'Content search failed. Check the search pattern or try another folder.'
                : 'File search failed. Try another folder.',
          });
        }
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [connected, searchQuery, searchMode, currentPath, fileSend, store]);

  const resultCount = searchMode === 'files' ? searchResults.length : contentSearchResults.length;

  useEffect(() => {
    if (resultCount === 0 && focusedIndex !== 0) {
      store.getState().setFocusedIndex(0);
    } else if (focusedIndex >= resultCount && resultCount > 0) {
      store.getState().setFocusedIndex(resultCount - 1);
    }
  }, [focusedIndex, resultCount, store]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-index="${focusedIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [focusedIndex]);

  return (
    <div className="flex flex-col min-h-0 min-w-0 flex-1 overflow-hidden">
      <ViewerPanel className="flex flex-col gap-1 flex-none px-2 py-1" edge="bottom">
        <div className="flex gap-2 items-center">
          <TextInput
            ref={inputRef}
            autoCapitalize="off"
            autoCorrect="off"
            label={searchMode === 'files' ? 'Search files' : 'Search content'}
            hideLabel
            icon={<Search className="size-4" />}
            value={searchQuery}
            onChange={(value) => store.getState().setSearchQuery(value)}
            placeholder={searchMode === 'files' ? 'Search files…' : 'Search content…'}
            className="min-w-0 flex-1"
          />
          {status === 'loading' && <Spinner size="sm" label="Searching" />}
        </div>
        <SegmentedControl
          label="Search mode"
          hideLabel
          fill
          options={[
            { value: 'files', label: 'Files' },
            { value: 'content', label: 'Content' },
          ]}
          value={searchMode}
          onChange={(value) => store.getState().setSearchMode(value)}
          onMouseDown={(e) => e.preventDefault()}
        />
      </ViewerPanel>

      {status === 'partial' && (
        <Text as="div" sans role="status" color="warning" className="flex-none px-2 py-1">
          Partial results. Some files or folders couldn’t be read.
        </Text>
      )}
      {status === 'disconnected' && (
        <Text as="div" sans role="status" color="warning" className="flex-none px-2 py-1">
          Connection lost. Search will retry after reconnecting.
        </Text>
      )}
      {typeof status === 'object' && resultCount > 0 && (
        <Text as="div" sans role="status" color="warning" className="flex-none px-2 py-1">
          Couldn’t refresh. Showing earlier matches for this search.
        </Text>
      )}
      <ScrollArea label="Search results" axis="y" data-preview-viewport className="min-w-0 flex-1">
        <div
          className="flex min-h-full flex-col"
          ref={listRef}
          onClick={(event) => {
            const row = (event.target as Element).closest<HTMLElement>('[data-index]');
            if (!row) return;
            store.getState().setFocusedIndex(Number(row.dataset.index));
            onPreview?.();
          }}
        >
          {searchMode === 'files' &&
            searchResults.map((r, i) => (
              <FileResultRow key={r.path} result={r} root={currentPath} index={i} focused={i === focusedIndex} />
            ))}
          {searchMode === 'content' &&
            contentSearchResults.map((r, i) => (
              <ContentResultRow
                key={`${r.path}:${r.line ?? ''}:${i}`}
                result={r}
                root={currentPath}
                index={i}
                focused={i === focusedIndex}
              />
            ))}
          {typeof status === 'object' && !resultCount && <Placeholder isError>{status.error}</Placeholder>}
          {status === 'partial' && !resultCount && (
            <Placeholder>No matches for “{searchQuery.trim()}” in the files that could be read.</Placeholder>
          )}
          {status === 'complete' && !resultCount && (
            <Placeholder>
              {searchMode === 'files' ? 'No files match' : 'No file contains'} “{searchQuery.trim()}”.
            </Placeholder>
          )}
          {!searchQuery.trim() && <Placeholder>Type to search</Placeholder>}
        </div>
      </ScrollArea>
    </div>
  );
}

function FileResultRow({
  result,
  root,
  index,
  focused,
}: {
  result: FileSearchResult;
  root: string;
  index: number;
  focused: boolean;
}) {
  const displayPath = result.path.startsWith(root + '/') ? result.path.slice(root.length + 1) : result.path;
  // Indices count code points.
  const chars = Array.from(displayPath);
  const offset = Array.from(result.path).length - chars.length;
  const highlighted = new Set(result.indices.map((i) => i - offset));

  const segments: { text: string; hi: boolean }[] = [];
  let i = 0;
  while (i < chars.length) {
    const h = highlighted.has(i);
    let j = i + 1;
    while (j < chars.length && highlighted.has(j) === h) j++;
    segments.push({ text: chars.slice(i, j).join(''), hi: h });
    i = j;
  }

  return (
    <ViewerRow
      data-index={index}
      className="flex items-start gap-2 px-2 select-none pointer-coarse:items-center"
      selection={focused ? 'current' : 'none'}
    >
      <span className="flex h-[1lh] shrink-0 items-center">
        <Text variant="inherit" className="shrink-0" color={focused ? 'inherit' : 'secondary'}>
          <File className="size-3.5" />
        </Text>
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">
        {segments.map((seg, k) => (
          <Text
            variant="inherit"
            key={k}
            underline={seg.hi && focused}
            color={seg.hi && !focused ? 'yellow' : 'inherit'}
          >
            <BreakablePath path={seg.text} />
          </Text>
        ))}
      </span>
    </ViewerRow>
  );
}

function ContentResultRow({
  result,
  root,
  index,
  focused,
}: {
  result: SearchResult;
  root: string;
  index: number;
  focused: boolean;
}) {
  const displayPath = result.path.startsWith(root + '/') ? result.path.slice(root.length + 1) : result.path;

  return (
    <ViewerRow
      data-index={index}
      className="flex flex-col px-2 py-0.5 select-none pointer-coarse:justify-center"
      selection={focused ? 'current' : 'none'}
    >
      <div className="flex items-start gap-1.5 min-w-0">
        <span className="flex h-[1lh] shrink-0 items-center">
          <Text variant="inherit" className="shrink-0" color={focused ? 'inherit' : 'secondary'}>
            <FileText className="size-3.5" />
          </Text>
        </span>
        <span className="min-w-0 flex-1 wrap-anywhere">
          <BreakablePath path={displayPath} />
          {result.line != null && (
            <Text variant="inherit" color={focused ? 'inherit' : 'secondary'}>
              :{result.line}
            </Text>
          )}
        </span>
      </div>
      {result.text && (
        <Text as="div" variant="inherit" className="min-w-0 truncate pl-5" color={focused ? 'inherit' : 'secondary'}>
          {result.text}
        </Text>
      )}
    </ViewerRow>
  );
}

// Long paths wrap, preferably after a slash.
function BreakablePath({ path }: { path: string }) {
  return path.split('/').map((part, i, all) => (
    <span key={i}>
      {part}
      {i < all.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </span>
  ));
}
