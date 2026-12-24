import { useLayoutEffect, useRef } from 'react';
import { Button } from '@/ui/Button';
import { ViewerPanel } from '@/ui/Viewer';
import { canPull } from '@/lib/gitStatus';
import { joinPath } from '@/lib/utils';
import type { FileEntry } from '@/protocol/file-messages';
import { useFileStore } from '@/state/fileStore';
import { useStore } from '@/state/store';
import { statusActions, type GitItem } from './GitStatus';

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
  missingDefault: boolean;
  gitItem?: GitItem;
  hasResult: boolean;
  /** Whether Open runs the server's opener. */
  opensOnServer: boolean;
  canShowSource: boolean;
  ignoreAllSpace: boolean;
  diffContext: number;
  narrow: boolean;
  expanded: boolean;
  onExpand: (open: boolean) => void;
  press: (key: string) => void;
  closeQuery: () => void;
  restoreFocus: () => void;
  onBrowse: (path: string) => void;
}

/** Commands share the keyboard handler, including its confirmations. */
export function TouchActions({
  entry,
  missingDefault,
  gitItem,
  hasResult,
  opensOnServer,
  canShowSource,
  ignoreAllSpace,
  diffContext,
  narrow,
  expanded,
  onExpand,
  press,
  closeQuery,
  restoreFocus,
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
  const openFile: Action = [opensOnServer ? 'Open on server' : 'Open', 'enter'];
  const open: Action = searchMode === 'off' && entry?.is_dir && path ? ['Browse', () => onBrowse(path)] : openFile;
  // The longer label leaves a narrow row space for one action beside it and More.
  const roomy = !(opensOnServer && narrow);

  // Another selection can take away the focused button.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    if (document.activeElement === document.body) restoreFocus();
  });

  if (isFilterActive || searchMode !== 'off') {
    if (!isGitMode && hasResult) {
      primary.push(open);
      (roomy ? primary : more).push(['Insert path', 'ctrl+enter']);
    }
    primary.push([isFilterActive ? 'Close filter' : 'Exit search', closeQuery]);
  } else if (isGitMode) {
    if (gitView === 'status' && gitStatus?.is_repo) {
      const actions = statusActions(gitStatus, gitItem);
      const header = gitItem?.kind === 'section-header';
      if (actions.open) primary.push(openFile);
      if (actions.stage) primary.push([header ? 'Stage section' : 'Stage', 's']);
      if (actions.unstage) primary.push(['Unstage', 'u']);
      if (actions.discard) primary.push([actions.untracked ? 'Delete' : 'Discard', 'd']);
      if (actions.commit) {
        (header && gitItem.section === 'staged' ? primary : more).push(['Unstage all', 'U']);
        primary.push(['Commit', 'c']);
      }
      if (actions.tracked) {
        if (!header || gitItem.section !== 'unstaged') more.push(['Stage tracked', 'S']);
        more.push(['Discard all', 'D']);
      }
      if (gitItem?.kind === 'file') more.push([ignoreAllSpace ? 'Show whitespace' : 'Ignore whitespace', 'w']);
    }
    if (gitView !== 'branch' && gitView !== 'status') primary.push(['Status', 's']);
    if (gitView !== 'log' && (gitView !== 'status' || gitStatus?.is_repo)) primary.push(['Log', 'o']);
    if ((gitView === 'status' || gitView === 'log') && gitStatus?.is_repo) {
      more.push(['Branches', 'b']);
      if (gitStatus.has_remotes) more.push(['Fetch', 'f']);
      if (canPull(gitStatus)) more.push(['Pull', 'F']);
      if (gitStatus.has_remotes) more.push(['Push', 'P']);
      more.push(['Stash', 'z'], ['Worktrees', '%']);
      if (!narrow) more.push(maximize);
    }
    if (!missingDefault && (gitView !== 'status' || gitItem?.kind === 'file')) {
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

  more.unshift(...primary.splice(roomy ? 3 : 2));
  const button = ([label, command]: Action) => (
    <Button
      key={label}
      size="sm"
      className="min-h-11 min-w-0 flex-auto"
      onClick={() => {
        onExpand(false);
        if (typeof command === 'string') press(command);
        else command();
      }}
    >
      {label}
    </Button>
  );
  if (!primary.length && !more.length) return null;
  return (
    <ViewerPanel
      edge="top"
      plain
      data-file-actions
      onMouseDown={(event) => event.preventDefault()}
      onFocus={(event) => {
        focused.current = event.target;
      }}
      className="flex max-h-[65%] flex-none flex-col gap-1 p-1"
    >
      {expanded && more.length > 0 && (
        <ViewerPanel
          edge="bottom"
          className="relative grid min-h-0 grid-cols-2 gap-1 overflow-y-auto overscroll-contain pb-1 md:grid-cols-4"
        >
          {more.map(button)}
        </ViewerPanel>
      )}
      <div className="flex flex-none gap-1">
        {primary.map(button)}
        {more.length > 0 && (
          <Button
            size="sm"
            aria-expanded={expanded}
            className="min-h-11 min-w-0 flex-auto"
            onClick={() => onExpand(!expanded)}
          >
            {expanded ? 'Less' : 'More'}
          </Button>
        )}
      </div>
    </ViewerPanel>
  );
}
