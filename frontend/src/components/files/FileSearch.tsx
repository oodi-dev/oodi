import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Search, File, FileText } from 'lucide-react';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Placeholder } from './Placeholder';
import { ScrollableArea } from '@astryxdesign/core/ScrollableArea';
import { clsx } from 'clsx';
import { useFileStore } from '@/state/fileStore';
import { FileConnectionError } from '@/hooks/useFileSocket';
import { plainTextInput } from '@/lib/touch';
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
    <VStack className="min-h-0 min-w-0 flex-1 overflow-hidden">
      <VStack gap={1} className="flex-none border-b border-border px-2 py-1">
        <HStack gap={2} vAlign="center">
          <TextInput
            ref={(input) => {
              inputRef.current = input;
              plainTextInput(input);
            }}
            label={searchMode === 'files' ? 'Search files' : 'Search content'}
            isLabelHidden
            size="sm"
            startIcon={Search}
            value={searchQuery}
            onChange={(value) => store.getState().setSearchQuery(value)}
            placeholder={searchMode === 'files' ? 'Search files…' : 'Search content…'}
            controlClassName="min-w-0 flex-1"
          />
          {status === 'loading' && <Spinner size="sm" aria-label="Searching" />}
        </HStack>
        <SegmentedControl
          label="Search mode"
          size="sm"
          layout="fill"
          value={searchMode}
          onChange={(value) => store.getState().setSearchMode(value as 'files' | 'content')}
          onMouseDown={(e) => e.preventDefault()}
        >
          <SegmentedControlItem value="files" label="Files" />
          <SegmentedControlItem value="content" label="Content" />
        </SegmentedControl>
      </VStack>

      {status === 'partial' && (
        <div role="status" className="btm-sans flex-none px-2 py-1 text-yellow-vivid">
          Partial results. Some files or folders couldn’t be read.
        </div>
      )}
      {status === 'disconnected' && (
        <div role="status" className="btm-sans flex-none px-2 py-1 text-yellow-vivid">
          Connection lost. Search will retry after reconnecting.
        </div>
      )}
      {typeof status === 'object' && resultCount > 0 && (
        <div role="status" className="btm-sans flex-none px-2 py-1 text-yellow-vivid">
          Couldn’t refresh. Showing earlier matches for this search.
        </div>
      )}
      <ScrollableArea
        label="Search results"
        axis="block"
        data-preview-viewport
        className="min-w-0 flex-1 overflow-auto"
      >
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
      </ScrollableArea>
    </VStack>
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
    <div
      data-index={index}
      className={clsx(
        'flex items-start gap-2 px-2 leading-tight cursor-pointer select-none pointer-coarse:min-h-11 pointer-coarse:items-center',
        focused ? 'bg-accent-bg text-on-accent' : 'hover:bg-overlay-hover',
      )}
    >
      <span className="flex h-[1lh] shrink-0 items-center">
        <File className={clsx('size-3.5', focused ? 'text-on-accent' : 'text-secondary')} />
      </span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {segments.map((seg, k) => (
          <span key={k} className={seg.hi ? (focused ? 'underline' : 'text-yellow-vivid') : undefined}>
            <BreakablePath path={seg.text} />
          </span>
        ))}
      </span>
    </div>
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
    <div
      data-index={index}
      className={clsx(
        'flex flex-col px-2 py-0.5 cursor-pointer select-none pointer-coarse:min-h-11 pointer-coarse:justify-center',
        focused ? 'bg-accent-bg text-on-accent' : 'hover:bg-overlay-hover',
      )}
    >
      <div className="flex items-start gap-1.5 min-w-0 leading-tight">
        <span className="flex h-[1lh] shrink-0 items-center">
          <FileText className={clsx('size-3.5', focused ? 'text-on-accent' : 'text-secondary')} />
        </span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <BreakablePath path={displayPath} />
          {result.line != null && <span className={focused ? 'text-on-accent' : 'text-secondary'}>:{result.line}</span>}
        </span>
      </div>
      {result.text && (
        <div className={clsx('min-w-0 truncate pl-5 leading-tight', focused ? 'text-on-accent' : 'text-secondary')}>
          {result.text}
        </div>
      )}
    </div>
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
