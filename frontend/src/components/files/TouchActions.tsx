import { Button } from '@astryxdesign/core/Button';
import { DEFAULT_TYPE_SCALE } from '@/lib/astryx-theme';
import { joinPath } from '@/lib/utils';
import type { FileEntry } from '@/protocol/file-messages';
import { useFileStore } from '@/state/fileStore';
import { useStore } from '@/state/store';
import type { GitItem } from './GitStatus';

type Action = [label: string, command: string | (() => void)];

async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(path);
    useStore.getState().showToast('Path copied', 'info');
  } catch {
    useStore.getState().showToast('Could not copy the path to the clipboard', 'error');
  }
}

interface TouchActionsProps {
  entry?: FileEntry;
  gitItem?: GitItem;
  hasResult: boolean;
  canShowSource: boolean;
  ignoreAllSpace: boolean;
  diffContext: number;
  narrow: boolean;
  expanded: boolean;
  onExpand: (open: boolean) => void;
  press: (key: string) => void;
  closeQuery: () => void;
  onBrowse: (path: string) => void;
}

/** Commands share the keyboard handler, including its confirmations. */
export function TouchActions({
  entry,
  gitItem,
  hasResult,
  canShowSource,
  ignoreAllSpace,
  diffContext,
  narrow,
  expanded,
  onExpand,
  press,
  closeQuery,
  onBrowse,
}: TouchActionsProps) {
  const currentPath = useFileStore((s) => s.currentPath);
  const isFilterActive = useFileStore((s) => s.isFilterActive);
  const searchMode = useFileStore((s) => s.searchMode);
  const isGitMode = useFileStore((s) => s.isGitMode);
  const gitView = useFileStore((s) => s.gitView);
  const gitStatus = useFileStore((s) => s.gitStatus);
  const selectedPaths = useFileStore((s) => s.selectedPaths);
  const yankRegister = useFileStore((s) => s.yankRegister);
  const showDotFiles = useFileStore((s) => s.showDotFiles);
  const showIgnored = useFileStore((s) => s.showIgnored);
  const wrapLines = useFileStore((s) => s.wrapLines);
  const previewSource = useFileStore((s) => s.previewSource);
  const previewFullscreen = useFileStore((s) => s.previewFullscreen);
  const treeDepth = useFileStore((s) => s.treeDepth);
  const primary: Action[] = [];
  const more: Action[] = [];
  const maximize: Action = [previewFullscreen ? 'Show list' : 'Maximize', 'm'];

  const path = entry && joinPath(currentPath, entry.name);
  const open: Action =
    searchMode === 'off' && entry?.is_dir && path ? ['Browse', () => onBrowse(path)] : ['Open', 'enter'];

  if (isFilterActive || searchMode !== 'off') {
    if (!isGitMode && hasResult) primary.push(open, ['Insert path', 'ctrl+enter']);
    primary.push([isFilterActive ? 'Close filter' : 'Exit search', closeQuery]);
  } else if (isGitMode) {
    if (gitView === 'status' && gitStatus?.is_repo) {
      const staged = gitItem?.section === 'staged';
      if (gitItem?.kind === 'file') {
        if (gitItem.status !== 'deleted') primary.push(['Open', 'enter']);
        primary.push(staged ? ['Unstage', 'u'] : ['Stage', 's']);
        if (!staged) primary.push([gitItem.section === 'untracked' ? 'Delete' : 'Discard', 'd']);
      } else if (gitItem) {
        primary.push(staged ? ['Unstage all', 'U'] : ['Stage section', 's']);
      }
      if (gitStatus.staged.length) {
        primary.push(['Commit', 'c']);
        if (!staged || gitItem?.kind === 'file') more.push(['Unstage all', 'U']);
      }
      if (gitStatus.unstaged.length) {
        if (gitItem?.kind !== 'section-header' || gitItem.section !== 'unstaged') more.push(['Stage tracked', 'S']);
        more.push(['Discard all', 'D']);
      }
      more.push([ignoreAllSpace ? 'Show whitespace' : 'Ignore whitespace', 'w']);
    }
    if (gitView !== 'branch' && gitView !== 'status') primary.push(['Status', 's']);
    if (gitView !== 'log' && (gitView !== 'status' || gitStatus?.is_repo)) primary.push(['Log', 'o']);
    if ((gitView === 'status' || gitView === 'log') && gitStatus?.is_repo) {
      more.push(['Branches', 'b'], ['Fetch', 'f'], ['Pull', 'F'], ['Push', 'P'], ['Stash', 'z'], ['Worktrees', '%']);
      if (!narrow) more.push(maximize);
    }
    if (gitView !== 'status' || gitStatus?.is_repo) {
      more.push(['Less context', '-'], ['More context', '+'], [`Reset (${diffContext})`, '0']);
    }
  } else {
    if (selectedPaths.size) {
      primary.push(['Copy', 'y'], ['Cut', 'x'], ['Trash', 'd']);
      more.push(['Clear selection', useFileStore.getState().clearSelection]);
    } else if (entry) {
      primary.push(open, ['Rename', 'r'], ['Trash', 'd']);
      more.push(['Copy', 'y'], ['Cut', 'x']);
    } else {
      primary.push(['Add', 'a'], ['Up', 'h']);
    }
    if (path) {
      more.push(
        [selectedPaths.has(path) ? 'Deselect' : 'Select', () => useFileStore.getState().toggleSelectedPath(path)],
        ['Copy path', () => void copyPath(path)],
        ['Insert path', 'ctrl+enter'],
      );
      if (entry?.is_dir)
        more.push(['Go here in shell', 'enter'], [`Depth + (${treeDepth})`, 'ctrl+n'], ['Depth −', 'ctrl+p']);
    }
    if (yankRegister)
      more.push(
        ['Paste', 'p'],
        [
          yankRegister.mode === 'cut' ? 'Cancel cut' : 'Cancel copy',
          () => useFileStore.getState().setYankRegister(null),
        ],
      );
    if (entry || selectedPaths.size) more.push(['Add', 'a'], ['Up', 'h'], ['Delete', 'D']);
    more.push(
      ['Home', '~'],
      [showDotFiles ? 'Hide dotfiles' : 'Show dotfiles', '.'],
      [showIgnored ? 'Hide ignored' : 'Show ignored', 'i'],
      [wrapLines ? 'Unwrap lines' : 'Wrap lines', 'w'],
    );
    if (canShowSource) more.push([previewSource ? 'Render' : 'View source', 'v']);
    if (!narrow) more.push(maximize);
  }

  more.unshift(...primary.splice(3));
  const button = ([label, command]: Action) => (
    <Button
      key={label}
      size="sm"
      label={label}
      className="min-h-11 min-w-0 flex-auto"
      onClick={() => {
        onExpand(false);
        if (typeof command === 'string') press(command);
        else command();
      }}
    />
  );
  if (!primary.length && !more.length) return null;
  return (
    <div
      data-file-actions
      style={DEFAULT_TYPE_SCALE}
      onMouseDown={(event) => event.preventDefault()}
      className="btm-sans flex max-h-[65%] flex-none flex-col gap-1 border-t border-border p-1"
    >
      {expanded && more.length > 0 && (
        <div className="grid min-h-0 grid-cols-2 gap-1 overflow-y-auto overscroll-contain border-b border-border pb-1 md:grid-cols-4">
          {more.map(button)}
        </div>
      )}
      <div className="flex flex-none gap-1">
        {primary.map(button)}
        {more.length > 0 && (
          <Button
            size="sm"
            label={expanded ? 'Less' : 'More'}
            aria-expanded={expanded}
            className="min-h-11 min-w-0 flex-auto"
            onClick={() => onExpand(!expanded)}
          />
        )}
      </div>
    </div>
  );
}
