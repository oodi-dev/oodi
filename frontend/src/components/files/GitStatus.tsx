import { DiffStat } from '@/ui/Diff';
import { Text } from '@/ui/Text';
import { useEffect, useLayoutEffect } from 'react';
import { Plus, Pencil, Trash2, ArrowRight, FileQuestion, ChevronRight, ChevronDown } from 'lucide-react';
import { ScrollArea } from '@/ui/ScrollArea';
import { ViewerRow } from '@/ui/Viewer';
import { useFileStore } from '@/state/fileStore';
import { useSelectedRowInView } from '@/hooks/useSelectedRowInView';
import type { GitStatusResult, FileStatus } from '@/protocol/file-messages';
import { Placeholder } from './Placeholder';
import { cleanStatus } from '@/lib/gitStatus';
import { smartCase } from '@/lib/smartCase';

export interface GitItem {
  kind: 'section-header' | 'file';
  section: string;
  path?: string;
  oldPath?: string | null;
  status?: FileStatus;
  additions?: number;
  deletions?: number;
  count?: number;
}

export function statusActions(status: GitStatusResult | null, item?: GitItem) {
  const file = item?.kind === 'file';
  const staged = item?.section === 'staged';
  const tracked = !!status?.unstaged.length;
  const commit = !!status?.staged.length;
  const removed =
    staged &&
    file &&
    status?.unstaged.some(
      (entry) => (entry.path === item.path && entry.status === 'deleted') || entry.old_path === item.path,
    );
  return {
    open: file && item.status !== 'deleted' && !removed,
    stage: !!item && !staged,
    unstage: file && staged && !!status?.head.commit_sha,
    needsCommit: file && staged && !status?.head.commit_sha,
    discard: file && !staged,
    untracked: item?.section === 'untracked',
    tracked,
    commit,
  };
}

const ROW_IN_VIEW = { row: (index: number) => `[data-git-index="${index}"]`, header: null };

const SECTION_LABELS: Record<string, string> = {
  staged: 'STAGED CHANGES',
  unstaged: 'UNSTAGED CHANGES',
  untracked: 'UNTRACKED FILES',
};

export const ALL_GIT_SECTIONS = new Set(['staged', 'unstaged', 'untracked']);

export function computeGitItems(gitStatus: GitStatusResult, expandedSections: Set<string>): GitItem[] {
  const items: GitItem[] = [];

  if (gitStatus.staged.length > 0) {
    items.push({
      kind: 'section-header',
      section: 'staged',
      count: gitStatus.staged.length,
      additions: gitStatus.staged.reduce((sum, entry) => sum + entry.additions, 0),
      deletions: gitStatus.staged.reduce((sum, entry) => sum + entry.deletions, 0),
    });
    if (expandedSections.has('staged')) {
      for (const entry of gitStatus.staged) {
        items.push({
          kind: 'file',
          section: 'staged',
          path: entry.path,
          oldPath: entry.old_path,
          status: entry.status,
          additions: entry.additions,
          deletions: entry.deletions,
        });
      }
    }
  }

  if (gitStatus.unstaged.length > 0) {
    items.push({
      kind: 'section-header',
      section: 'unstaged',
      count: gitStatus.unstaged.length,
      additions: gitStatus.unstaged.reduce((sum, entry) => sum + entry.additions, 0),
      deletions: gitStatus.unstaged.reduce((sum, entry) => sum + entry.deletions, 0),
    });
    if (expandedSections.has('unstaged')) {
      for (const entry of gitStatus.unstaged) {
        items.push({
          kind: 'file',
          section: 'unstaged',
          path: entry.path,
          oldPath: entry.old_path,
          status: entry.status,
          additions: entry.additions,
          deletions: entry.deletions,
        });
      }
    }
  }

  if (gitStatus.untracked.length > 0) {
    items.push({
      kind: 'section-header',
      section: 'untracked',
      count: gitStatus.untracked.length,
      additions: gitStatus.untracked.reduce((sum, path) => sum + (gitStatus.untracked_stats[path]?.additions ?? 0), 0),
      deletions: gitStatus.untracked.reduce((sum, path) => sum + (gitStatus.untracked_stats[path]?.deletions ?? 0), 0),
    });
    if (expandedSections.has('untracked')) {
      for (const path of gitStatus.untracked) {
        const stats = gitStatus.untracked_stats[path];
        items.push({
          kind: 'file',
          section: 'untracked',
          path,
          status: 'added',
          additions: stats?.additions ?? 0,
          deletions: stats?.deletions ?? 0,
        });
      }
    }
  }

  return items;
}

/** Drops non-matching file items and any section header left with no matches. */
export function filterGitItems(items: GitItem[], query: string): GitItem[] {
  if (!query) return items;
  const matches = smartCase(query);
  const result: GitItem[] = [];
  let headerIndex = -1;
  let matched = false;

  const commitHeader = () => {
    if (headerIndex !== -1 && !matched) {
      result.splice(headerIndex, 1);
    }
    headerIndex = -1;
    matched = false;
  };

  for (const item of items) {
    if (item.kind === 'section-header') {
      commitHeader();
      result.push(item);
      headerIndex = result.length - 1;
    } else if (item.path && matches(item.path)) {
      result.push(item);
      matched = true;
    }
  }
  commitHeader();
  return result;
}

const STATUS_ICONS: Record<
  FileStatus,
  { Icon: typeof Plus; label: string; color: 'green' | 'yellow' | 'red' | 'purple' }
> = {
  added: { Icon: Plus, label: 'Added', color: 'green' },
  modified: { Icon: Pencil, label: 'Modified', color: 'yellow' },
  deleted: { Icon: Trash2, label: 'Deleted', color: 'red' },
  renamed: { Icon: ArrowRight, label: 'Renamed', color: 'purple' },
  typechange: { Icon: FileQuestion, label: 'Type changed', color: 'yellow' },
};

// Selected rows use the accent ink: semantic hues vanish on the accent background.
function StatusIcon({ status, selected }: { status: FileStatus; selected: boolean }) {
  const { Icon, label, color } = STATUS_ICONS[status];
  return (
    <Text variant="inherit" color={selected ? 'inherit' : color}>
      <Icon role="img" aria-label={label} data-git-status-icon className="size-3 shrink-0" />
    </Text>
  );
}

/** `onPreview`: a file was tapped or clicked. */
export function GitStatus({ onPreview }: { onPreview?: () => void } = {}) {
  const currentPath = useFileStore((s) => s.currentPath);
  const gitStatus = useFileStore((s) => s.gitStatus);
  const gitFocusedIndex = useFileStore((s) => s.gitFocusedIndex);
  const rowReveal = useFileStore((s) => s.rowReveal);
  const gitExpandedSections = useFileStore((s) => s.gitExpandedSections);
  const isFilterActive = useFileStore((s) => s.isFilterActive);
  const filterQuery = useFileStore((s) => s.filterQuery);

  const expandedSections = isFilterActive ? ALL_GIT_SECTIONS : gitExpandedSections;
  const all = gitStatus ? computeGitItems(gitStatus, expandedSections) : [];
  const items = filterGitItems(all, isFilterActive ? filterQuery : '');

  const { viewportRef, select, reveal } = useSelectedRowInView(ROW_IN_VIEW);
  // Every render can replace or move the row. Unchanged, it stays put unless it was in view.
  useLayoutEffect(() => {
    // A discard, commit or index refresh can remove the last selected row.
    if (gitStatus && gitFocusedIndex >= items.length && gitFocusedIndex > 0) {
      useFileStore.getState().setGitFocusedIndex(Math.max(0, items.length - 1));
      return;
    }
    select(gitFocusedIndex);
  });
  useEffect(() => {
    if (rowReveal) reveal();
  }, [rowReveal, reveal]);

  if (!gitStatus) {
    return <Placeholder isLoading>Loading…</Placeholder>;
  }

  if (!gitStatus.is_repo) {
    return <Placeholder>Not a Git repository. Open Git mode from a pane inside one.</Placeholder>;
  }

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {items.length === 0 ? (
        <Placeholder>
          <span className="wrap-anywhere">
            {all.length ? `No changes match “${filterQuery}”.` : cleanStatus(gitStatus, currentPath)}
          </span>
        </Placeholder>
      ) : (
        <ScrollArea ref={viewportRef} label="Changes" axis="y" data-preview-viewport className="flex-1">
          <div>
            {items.map((item, i) => {
              if (item.kind === 'section-header') {
                const expanded = expandedSections.has(item.section);
                return (
                  <ViewerRow
                    key={`header-${item.section}`}
                    data-git-index={i}
                    onClick={() => {
                      useFileStore.getState().setGitFocusedIndex(i);
                      useFileStore.getState().toggleGitSection(item.section);
                    }}
                    className="flex items-center gap-1.5 px-2 select-none"
                    selection={i === gitFocusedIndex ? 'current' : 'none'}
                    muted
                  >
                    {expanded ? (
                      <ChevronDown className="size-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="size-3.5 shrink-0" />
                    )}
                    <Text variant="inherit" className="min-w-0 flex-1 truncate" weight="medium">
                      {SECTION_LABELS[item.section] ?? item.section}
                    </Text>
                    <DiffStat
                      additions={item.additions ?? 0}
                      deletions={item.deletions ?? 0}
                      selected={i === gitFocusedIndex}
                      showZeroes
                    />
                  </ViewerRow>
                );
              }

              const path = item.path || '';
              const lastSlash = path.lastIndexOf('/');
              const dir = lastSlash >= 0 ? path.slice(0, lastSlash + 1) : '';
              const filename = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
              return (
                <ViewerRow
                  key={`${item.section}-${item.path}`}
                  data-git-index={i}
                  onClick={() => {
                    useFileStore.getState().setGitFocusedIndex(i);
                    onPreview?.();
                  }}
                  className="flex items-start gap-2 px-2 pl-5 pointer-coarse:items-center"
                  selection={i === gitFocusedIndex ? 'current' : 'none'}
                  title={item.oldPath ? `${item.oldPath} → ${path}` : path}
                >
                  <span className="flex h-[1lh] shrink-0 items-center">
                    <StatusIcon status={item.status!} selected={i === gitFocusedIndex} />
                  </span>
                  {/* Long paths wrap (preferably after a slash) instead of truncating. */}
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {dir && (
                      <Text variant="inherit" color={i === gitFocusedIndex ? 'inherit' : 'secondary'}>
                        {dir.split('/').map((segment, j, all) =>
                          j < all.length - 1 ? (
                            <span key={j}>
                              {segment}/<wbr />
                            </span>
                          ) : null,
                        )}
                      </Text>
                    )}
                    <span>{filename}</span>
                    {item.oldPath && (
                      <Text variant="inherit" className="ml-2" color={i === gitFocusedIndex ? 'inherit' : 'secondary'}>
                        ← {item.oldPath}
                      </Text>
                    )}
                  </span>
                  <span className="flex h-[1lh] shrink-0 items-center">
                    <DiffStat
                      additions={item.additions ?? 0}
                      deletions={item.deletions ?? 0}
                      selected={i === gitFocusedIndex}
                    />
                  </span>
                </ViewerRow>
              );
            })}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
