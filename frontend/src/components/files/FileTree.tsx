import { Text } from '@/ui/Text';
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { IconButton } from '@/ui/Button';
import { Folder, File, ChevronRight, Ellipsis } from 'lucide-react';
import { ScrollArea } from '@/ui/ScrollArea';
import { ViewerRow } from '@/ui/Viewer';
import { joinPath } from '@/lib/utils';
import { useFileStore } from '@/state/fileStore';
import { useSelectedRowInView } from '@/hooks/useSelectedRowInView';
import type { FileEntry, GitStatusResult, ServerFileMessage } from '@/protocol/file-messages';
import { fileCounts, gitCounts, type GitCounts } from '@/lib/gitStatus';
import { GitIndicators } from '../GitIndicators';
import { KeyCap } from '@/ui/KeyCap';
import { Placeholder } from './Placeholder';
import { smartCase } from '@/lib/smartCase';

const ROW_IN_VIEW = { row: (index: number) => `[data-index="${index}"]`, header: null };

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

const NO_STATUSES: ReadonlyMap<string, GitStatusResult> = new Map();

interface FileTreeProps {
  fileSend: (type: string, payload: Record<string, unknown>) => Promise<ServerFileMessage>;
  onNavigate: (path: string) => void;
  /** A file was tapped or clicked. */
  onPreview?: () => void;
  onActions?: () => void;
}

export function FileTree({ fileSend, onNavigate, onPreview, onActions }: FileTreeProps) {
  const entries = useFileStore((s) => s.entries);
  const currentPath = useFileStore((s) => s.currentPath);
  const focusedIndex = useFileStore((s) => s.focusedIndex);
  const rowReveal = useFileStore((s) => s.rowReveal);
  const filterQuery = useFileStore((s) => s.filterQuery);
  const isFilterActive = useFileStore((s) => s.isFilterActive);
  const showDotFiles = useFileStore((s) => s.showDotFiles);
  const showIgnored = useFileStore((s) => s.showIgnored);
  const isLoading = useFileStore((s) => s.isLoading);
  const selectedPaths = useFileStore((s) => s.selectedPaths);
  const yankRegister = useFileStore((s) => s.yankRegister);
  // Statuses of one listing's repositories by path. A new listing starts without any.
  const [repos, setRepos] = useState({ entries, statuses: NO_STATUSES });
  const gitStatuses = repos.entries === entries ? repos.statuses : NO_STATUSES;

  const [markers, setMarkers] = useState(new Map<string, GitCounts>());
  useEffect(() => {
    let cancelled = false;
    setMarkers(new Map());
    if (entries.some((entry) => !entry.is_dir)) {
      void fileSend('git_status', { root: currentPath, path: '.' }).then(
        (response) => {
          if (!cancelled) setMarkers(fileCounts(response.payload as unknown as GitStatusResult));
        },
        () => {},
      );
    }
    return () => {
      cancelled = true;
    };
  }, [currentPath, entries, fileSend]);

  const cutPaths = yankRegister?.mode === 'cut' ? yankRegister.paths : [];

  const visible = useMemo(
    () =>
      entries.filter((e) => {
        if (!showDotFiles && e.name.startsWith('.')) return false;
        if (!showIgnored && e.is_ignored) return false;
        if (isFilterActive && filterQuery) {
          return smartCase(filterQuery)(e.name);
        }
        return true;
      }),
    [entries, showDotFiles, showIgnored, isFilterActive, filterQuery],
  );

  // Names can't contain a slash. A filter key that keeps the same folders scans nothing.
  const folderNames = visible
    .filter((entry) => entry.is_dir)
    .map((entry) => entry.name)
    .join('/');
  useEffect(() => {
    let cancelled = false;
    // Don't set state here. Every key of a fast filter would leave React
    // another render, and it throws after 50 commits in a row that do.
    const folders = folderNames ? folderNames.split('/') : [];

    const loadStatuses = async () => {
      // Keep repository scans asynchronous without flooding the file socket or
      // the backend's blocking-task pool in a large directory.
      for (let i = 0; i < folders.length && !cancelled; i += 8) {
        const batch = folders.slice(i, i + 8);
        await Promise.all(
          batch.map(async (name) => {
            const path = joinPath(currentPath, name);
            let status: GitStatusResult;
            try {
              const response = await fileSend('git_status', { root: currentPath, path: name });
              status = response.payload as unknown as GitStatusResult;
            } catch {
              // Keep what an earlier scan of this listing found.
              return;
            }
            if (cancelled) return;
            setRepos((previous) => {
              const shown = previous.entries === entries ? previous.statuses : NO_STATUSES;
              if (!status.is_repo && !shown.has(path)) return previous;
              const statuses = new Map(shown);
              if (status.is_repo) statuses.set(path, status);
              else statuses.delete(path);
              return { entries, statuses };
            });
          }),
        );
      }
    };

    void loadStatuses();

    return () => {
      cancelled = true;
    };
  }, [currentPath, entries, folderNames, fileSend]);

  const { viewportRef, select, reveal } = useSelectedRowInView(ROW_IN_VIEW);
  // Every render can replace or move the row. Unchanged, it stays put unless it was in view.
  useLayoutEffect(() => select(focusedIndex));
  useEffect(() => {
    if (rowReveal) reveal();
  }, [rowReveal, reveal]);

  if (isLoading) {
    return <Placeholder isLoading>Loading…</Placeholder>;
  }

  return (
    <ScrollArea ref={viewportRef} label="Files" axis="y" data-preview-viewport className="flex-1">
      <div className="flex min-h-full flex-col">
        {visible.map((entry, i) => {
          const fullPath = joinPath(currentPath, entry.name);
          return (
            <FileRow
              key={entry.name}
              entry={entry}
              index={i}
              focused={i === focusedIndex}
              currentPath={currentPath}
              isSelected={selectedPaths.has(fullPath)}
              isCut={cutPaths.includes(fullPath)}
              markers={entry.is_dir ? undefined : markers.get(entry.name)}
              gitStatus={gitStatuses.get(fullPath)}
              onNavigate={onNavigate}
              onPreview={onPreview}
              onActions={onActions}
            />
          );
        })}
        {visible.length === 0 && (
          <Placeholder>{emptyText(entries, isFilterActive ? filterQuery : '', showDotFiles, showIgnored)}</Placeholder>
        )}
      </div>
    </ScrollArea>
  );
}

/** Why no row shows, and what to do next. */
function emptyText(entries: FileEntry[], query: string, showDotFiles: boolean, showIgnored: boolean): ReactNode {
  if (query && entries.length) return `No files match “${query}”.`;
  if (!entries.length)
    return (
      <>
        Empty directory. Press <KeyCap keys="a" /> to add a file.
      </>
    );
  const dotFiles = !showDotFiles && entries.some((entry) => entry.name.startsWith('.'));
  const ignored = !showIgnored && entries.some((entry) => entry.is_ignored);
  if (dotFiles && ignored)
    return (
      <>
        Only dotfiles and ignored files here. Press <KeyCap keys="." /> and <KeyCap keys="i" /> to show them.
      </>
    );
  return (
    <>
      {dotFiles ? 'Only dotfiles here. Press ' : 'Only ignored files here. Press '}
      <KeyCap keys={dotFiles ? '.' : 'i'} /> to show them.
    </>
  );
}

function FileRow({
  entry,
  index,
  focused,
  currentPath,
  isSelected,
  isCut,
  gitStatus,
  markers,
  onNavigate,
  onPreview,
  onActions,
}: {
  entry: FileEntry;
  index: number;
  focused: boolean;
  currentPath: string;
  isSelected: boolean;
  isCut: boolean;
  markers?: GitCounts;
  gitStatus: GitStatusResult | undefined;
  onNavigate: (path: string) => void;
  onPreview?: () => void;
  onActions?: () => void;
}) {
  const fullPath = joinPath(currentPath, entry.name);

  return (
    <ViewerRow
      data-index={index}
      className="flex items-center gap-2 px-2"
      selection={focused ? 'current' : 'none'}
      onClick={() => {
        if (entry.is_dir) {
          onNavigate(fullPath);
        } else {
          // Previewing follows focus.
          useFileStore.getState().setFocusedIndex(index);
          onPreview?.();
        }
      }}
    >
      {isSelected ? (
        <Text
          variant="inherit"
          color={focused ? 'inherit' : 'blue'}
          className="size-3.5 shrink-0 flex items-center justify-center"
          aria-hidden
        >
          ■
        </Text>
      ) : entry.is_dir ? (
        <Text variant="inherit" className="shrink-0" color={focused ? 'inherit' : 'blue'}>
          <Folder className="size-3.5 shrink-0" />
        </Text>
      ) : (
        <Text variant="inherit" className="shrink-0" color={focused ? 'inherit' : 'secondary'}>
          <File className="size-3.5 shrink-0" />
        </Text>
      )}
      <Text variant="inherit" className="flex-1 truncate" strike={isCut} title={entry.name}>
        {entry.name}
      </Text>
      {markers && <GitIndicators counts={markers} plain={focused} />}
      {gitStatus && <GitStatusIndicators status={gitStatus} focused={focused} />}
      {entry.is_dir && onActions ? (
        <IconButton
          label={`Actions for ${entry.name}`}
          icon={<Ellipsis />}
          variant="inherit"
          className="min-h-11 min-w-11"
          onClick={(event) => {
            event.stopPropagation();
            useFileStore.getState().setFocusedIndex(index);
            onActions();
          }}
        />
      ) : entry.is_dir ? (
        <Text variant="inherit" className="shrink-0" color={focused ? 'inherit' : 'secondary'}>
          <ChevronRight className="size-3 shrink-0" />
        </Text>
      ) : (
        <Text variant="supporting" className="shrink-0" color={focused ? 'inherit' : 'secondary'}>
          {formatSize(entry.size)}
        </Text>
      )}
    </ViewerRow>
  );
}

function GitStatusIndicators({ status, focused }: { status: GitStatusResult; focused: boolean }) {
  // A folder inside a repo has its files' status, not its branch's.
  const counts = gitCounts(status);
  if (!status.is_repo_root) {
    counts.ahead = 0;
    counts.behind = 0;
  }
  const branch = status.is_repo_root ? status.head.branch : null;
  return <GitIndicators counts={counts} branch={branch} plain={focused} />;
}
