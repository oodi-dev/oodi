import { Button, IconButton } from '@/ui/Button';
import { ResizeHandle } from '@/ui/Divider';
import { ViewerPanel } from '@/ui/Viewer';
import { FilePath } from './FilePath';
import { useEffect, useLayoutEffect, useCallback, useMemo, useRef, useState } from 'react';
import { StateDot } from '@/ui/StateDot';
import { Text } from '@/ui/Text';
import { TextInput } from '@/ui/Field';
import { Token } from '@/ui/Token';
import { ChevronLeft, X } from 'lucide-react';
import { FileConnectionError, useFileSocket } from '@/hooks/useFileSocket';
import { useSidebarResize } from '@/hooks/useSidebarResize';
import { useFileStore, type GitView } from '@/state/fileStore';
import { useStore } from '@/state/store';
import { TouchActions } from './files/TouchActions';
import { Placeholder } from './files/Placeholder';
import { FileTree } from './files/FileTree';
import { FilePreview, ServerOpenNote, renderedKind } from './files/FilePreview';
import { LaunchStatus, fileName, withLaunch, type Launch } from './files/LaunchStatus';
import { Breadcrumb } from './files/Breadcrumb';
import { GitModeHeader } from './files/GitModeHeader';
import { canPull } from '@/lib/gitStatus';
import { filterGitLog } from '@/lib/gitGraph';
import { GitHistory } from './files/GitHistory';
import { BranchChanges, GitCommitDiffPreview } from './files/GitCommitDiffPreview';
import { GitCommitModal } from './files/GitCommitModal';
import { GitPopup, type GitPopupKind } from './files/GitPopup';
import { CreateEntryModal } from './files/CreateEntryModal';
import {
  GitStatus,
  statusActions,
  computeGitItems,
  filterGitItems,
  ALL_GIT_SECTIONS,
  type GitItem,
} from './files/GitStatus';
import { FileSearch } from './files/FileSearch';
import { KeyHint, type Hint } from '@/ui/KeyHint';
import { scrollViewerHints, ViewerHints, type ViewerKeys } from '@/ui/ViewerHints';
import { LoadingText } from '@/ui/LoadingText';
import { useMediaQuery } from '@/ui/useMediaQuery';
import { NARROW_QUERY, TOUCH_QUERY } from '@/lib/touch';
import { clsx } from 'clsx';
import { getParent, joinPath, stepIndex } from '@/lib/utils';
import { getSmoothScrollDuration, getTerminalFontSize } from '@/state/configDefaults';
import { activatesViewerButton, useViewerFocus } from '@/hooks/useViewerFocus';
import { usePressHint } from '@/hooks/usePressHint';
import { smoothScrollBy } from '@/lib/smoothScroll';
import { CONNECTION_STATE_LABEL } from '@/lib/connectionState';
import type {
  FileEntry,
  FileContent,
  GitStatusResult,
  StepRange,
  GitLogResult,
  GitCommitDiffResult,
  GitOp,
  GitRefsResult,
  WorktreeOp,
  FileDiff,
  TreeNode,
  FileSearchResult,
  OpenIfBinaryResult,
  SearchResult,
} from '@/protocol/file-messages';
import type { ClientMessage } from '@/protocol/messages';
import { openInEditor } from '../lib/openInEditor';
import { smartCase } from '@/lib/smartCase';

const MEDIA_EXTENSIONS = new Set([
  'pdf',
  'mp4',
  'webm',
  'mov',
  'avi',
  'mkv',
  'ogv',
  'mp3',
  'wav',
  'ogg',
  'flac',
  'm4a',
  'aac',
  'wma',
]);

const DEFAULT_SIDEBAR_RATIO = 1 / 3;

// `paths` are the unstaged entries a bulk discard confirmed.
type PendingDiscard = { path: string; untracked: boolean } | { paths: string[] };

// Leaves Cmd, Ctrl, and Alt chords of single-letter keys to the browser.
const isChord = (e: KeyboardEvent) => e.key.length === 1 && (e.metaKey || e.ctrlKey || e.altKey);

function scrollFilePreview(direction: 1 | -1) {
  const viewport =
    document.querySelector<HTMLElement>('.file-preview-scroll [data-preview-viewport]') ??
    (document.querySelector<HTMLIFrameElement>('.file-preview-scroll [data-html-preview]')?.contentDocument
      ?.scrollingElement as HTMLElement | null | undefined);
  if (viewport) {
    const duration = getSmoothScrollDuration(useStore.getState().config);
    smoothScrollBy(viewport, direction * (viewport.clientHeight / 2), duration);
  }
}

/** Entries the file list shows. */
function listedEntries(entries: FileEntry[], showDotFiles: boolean, showIgnored: boolean, query: string) {
  const matches = query ? smartCase(query) : null;
  return entries.filter(
    (e) => (showDotFiles || !e.name.startsWith('.')) && (showIgnored || !e.is_ignored) && (!matches || matches(e.name)),
  );
}

/** The git item list as currently navigable — forces all sections open and applies the filter while filtering. */
function visibleGitItems(
  gitStatus: GitStatusResult,
  expandedSections: Set<string>,
  isFilterActive: boolean,
  filterQuery: string,
): GitItem[] {
  const items = computeGitItems(gitStatus, isFilterActive ? ALL_GIT_SECTIONS : expandedSections);
  return isFilterActive ? filterGitItems(items, filterQuery) : items;
}

const isComparison = (view: string | StepRange): view is 'branch' | StepRange =>
  view === 'branch' || typeof view === 'object';

// Start long paths at the folder name while keeping the whole path scrollable.
function FolderPath({ path }: { path: string }) {
  return (
    <span
      dir="rtl"
      className="inline-block max-w-[calc(100%-7em)] overflow-x-auto align-bottom whitespace-pre [scrollbar-width:none]"
    >
      <Text as="bdi" mono dir="ltr" variant="inherit">
        {path}
      </Text>
    </span>
  );
}

function folderReason(error: unknown) {
  if (error instanceof FileConnectionError) return 'Connection lost.';
  if (error instanceof Error) {
    if (error.message === 'Permission denied') return 'Permission denied. Check access.';
    if (error.message === 'Folder not found') return 'Folder not found. Check the path.';
  }
  return 'Try again or choose another folder.';
}

interface FileBrowserOverlayProps {
  cwd: string | null;
  sessionId: string;
  paneId: string;
  send: (msg: ClientMessage) => void;
  onClose: () => void;
}

export function FileBrowserOverlay({ cwd, sessionId, paneId, send, onClose }: FileBrowserOverlayProps) {
  const { send: fileSend, state: fileConnectionState } = useFileSocket();
  const config = useStore((s) => s.config);
  const fileBrowserInitialMode = useStore((s) => s.fileBrowserInitialMode);
  const fileBrowserFocusFile = useStore((s) => s.fileBrowserFocusFile);
  const fontSize = getTerminalFontSize(config);
  const currentPath = useFileStore((s) => s.currentPath);
  const entries = useFileStore((s) => s.entries);
  const isLoading = useFileStore((s) => s.isLoading);
  const focusedIndex = useFileStore((s) => s.focusedIndex);
  const filterQuery = useFileStore((s) => s.filterQuery);
  const isFilterActive = useFileStore((s) => s.isFilterActive);
  const showDotFiles = useFileStore((s) => s.showDotFiles);
  const showIgnored = useFileStore((s) => s.showIgnored);
  const wrapLines = useFileStore((s) => s.wrapLines);
  const previewSource = useFileStore((s) => s.previewSource);
  const selectedFile = useFileStore((s) => s.selectedFile);
  const fileContent = useFileStore((s) => s.fileContent);
  const isGitMode = useFileStore((s) => s.isGitMode);
  const gitView = useFileStore((s) => s.gitView);
  const stepRange = typeof gitView === 'object' ? gitView : undefined;
  const [missingDefault, setMissingDefault] = useState(false);
  const branchChanges = isGitMode && (gitView === 'branch' || !!stepRange);
  const treeDepth = useFileStore((s) => s.treeDepth);
  const gitStatus = useFileStore((s) => s.gitStatus);
  const gitLog = useFileStore((s) => s.gitLog);
  const gitDiff = useFileStore((s) => s.gitDiff);
  const gitFocusedIndex = useFileStore((s) => s.gitFocusedIndex);
  const gitLogFocusedIndex = useFileStore((s) => s.gitLogFocusedIndex);
  const gitExpandedSections = useFileStore((s) => s.gitExpandedSections);
  const searchMode = useFileStore((s) => s.searchMode);
  const searchResults = useFileStore((s) => s.searchResults);
  const contentSearchResults = useFileStore((s) => s.contentSearchResults);
  const selectedPaths = useFileStore((s) => s.selectedPaths);
  const yankRegister = useFileStore((s) => s.yankRegister);
  const pendingRename = useFileStore((s) => s.pendingRename);
  const store = useFileStore;
  const initialized = useRef(false);
  const gitPreviewGenRef = useRef(0);
  const gitCommitPreviewGenRef = useRef(0);
  const filePreviewGenRef = useRef(0);
  const navigationGen = useRef(0);
  const hasListing = useRef(false);
  const [folderError, setFolderError] = useState<{
    path: string;
    focusTarget?: string;
    reason: string;
    retained: boolean;
  } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // Bumped on entering Git mode and on close: older replies must not reach the store.
  const gitGenRef = useRef(0);
  // A popup key typed while the status loads, opened once it's a repo.
  const pendingGitPopupRef = useRef<GitPopupKind | null>(null);
  const [ignoreAllSpace, setIgnoreAllSpace] = useState(false);
  const [diffContext, setDiffContext] = useState(DEFAULT_DIFF_CONTEXT);
  const [browserReady, setBrowserReady] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ paths: string[]; names: string[]; permanent: boolean } | null>(
    null,
  );
  const [pendingDiscard, setPendingDiscard] = useState<PendingDiscard | null>(null);
  const [commitModalOpen, setCommitModalOpen] = useState(false);
  const [gitPopup, setGitPopup] = useState<GitPopupKind | null>(null);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [moreActions, setMoreActions] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const touch = useMediaQuery(TOUCH_QUERY);
  // Narrow screens show the list or, after a tap on an entry, its preview.
  const narrow = useMediaQuery(NARROW_QUERY);
  const [keysOpen, setKeysOpen] = useState(false);
  const [previewShown, setPreviewShown] = useState(false);
  const showPreview = useCallback(() => setPreviewShown(true), []);
  const previewFullscreen = useFileStore((s) => s.previewFullscreen);
  // Touch screens type filters into an input, which opens the keyboard.
  const filterInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const pressStartedInPrompt = useRef(false);
  const { sidebarRatio, onDividerPointerDown } = useSidebarResize(rootRef, DEFAULT_SIDEBAR_RATIO);

  const handleCommitModalOpenChange = useCallback((open: boolean) => {
    setCommitModalOpen(open);
    if (!open) {
      window.requestAnimationFrame(() => rootRef.current?.focus());
    }
  }, []);

  const closeGitPopup = useCallback(() => setGitPopup(null), []);

  const prompting = !!(pendingRename || pendingDiscard || pendingDelete);
  const editing = prompting || isFilterActive || searchMode !== 'off';
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    // A shortcut can replace the focused button with a confirmation.
    if (pendingDelete || pendingDiscard || (wasEditing.current && !editing)) {
      rootRef.current?.focus({ preventScroll: true });
    }
    wasEditing.current = editing;
  }, [editing, pendingDelete, pendingDiscard]);

  useLayoutEffect(() => {
    if (touch && isFilterActive) filterInputRef.current?.focus();
  }, [touch, isFilterActive]);

  // Moving elsewhere returns to the list.
  useEffect(() => {
    setPreviewShown(false);
    store.getState().setPreviewFullscreen(false);
  }, [store, currentPath, isGitMode, gitView, searchMode, isFilterActive]);

  // Narrow screens hide the preview unless it's shown, and already fill the screen.
  useEffect(() => {
    if (narrow) store.getState().setPreviewFullscreen(false);
  }, [store, narrow]);

  // Keep display preferences and copied paths, but no rows or pending replies.
  useEffect(
    () => () => {
      navigationGen.current++;
      filePreviewGenRef.current++;
      gitGenRef.current++;
      gitPreviewGenRef.current++;
      gitCommitPreviewGenRef.current++;
      store.getState().closeBrowser();
    },
    [store],
  );

  useEffect(() => {
    if (!isGitMode) pendingGitPopupRef.current = null;
  }, [isGitMode]);

  useEffect(() => {
    if (!gitStatus) return;
    const kind = pendingGitPopupRef.current;
    pendingGitPopupRef.current = null;
    if (kind && popupAvailable(kind, gitStatus)) setGitPopup(kind);
  }, [gitStatus]);

  // Refocus after the popup's dialog has unmounted; focusing earlier hits the
  // still-modal dialog's inert backdrop and focus falls to <body>.
  const gitPopupOpened = useRef(false);
  useEffect(() => {
    if (gitPopup) {
      gitPopupOpened.current = true;
    } else if (gitPopupOpened.current) {
      gitPopupOpened.current = false;
      rootRef.current?.focus();
    }
  }, [gitPopup]);

  const handleCreateModalOpenChange = useCallback((open: boolean) => {
    setCreateModalOpen(open);
    if (!open) {
      window.requestAnimationFrame(() => rootRef.current?.focus());
    }
  }, []);

  // Show a neutral preview and drop pending responses when nothing is focused.
  const clearPreview = useCallback(() => {
    filePreviewGenRef.current += 1;
    setPreviewError(null);
    const st = store.getState();
    if (st.selectedFile !== null) st.setSelectedFile(null);
    if (st.fileContent !== null) st.setFileContent(null);
    if (st.selectedDirectory !== null) st.setSelectedDirectory(null);
    if (st.directoryTree !== null) st.setDirectoryTree(null);
  }, [store]);

  const navigate = useCallback(
    async (path: string, focusTarget?: string) => {
      const generation = ++navigationGen.current;
      setFolderError(null);
      store.getState().setIsLoading(true);
      try {
        const request = path === '~' ? { root: store.getState().currentPath, path } : { root: path, path: '.' };
        const resp = await fileSend('list_dir', request);
        if (generation !== navigationGen.current) return;
        hasListing.current = true;
        clearPreview();
        store.getState().setTreeDepth(1);
        const payload = resp.payload as { path: string; entries: FileEntry[] };
        store.getState().setCurrentPath(payload.path);
        store.getState().setEntries(payload.entries);
        if (focusTarget) {
          const target = payload.entries.find((e) => e.name === focusTarget);
          if (target?.name.startsWith('.')) store.getState().setShowDotFiles(true);
          if (target?.is_ignored) store.getState().setShowIgnored(true);
          const { showDotFiles, showIgnored } = store.getState();
          const visible = payload.entries.filter(
            (e) => (showDotFiles || !e.name.startsWith('.')) && (showIgnored || !e.is_ignored),
          );
          const idx = visible.findIndex((e) => e.name === focusTarget);
          if (idx !== -1) store.getState().setFocusedIndex(idx);
        }
      } catch (e) {
        if (generation !== navigationGen.current) return;
        setFolderError({ path, focusTarget, reason: folderReason(e), retained: hasListing.current });
        setPreviewShown(false);
        store.getState().setPreviewFullscreen(false);
      } finally {
        if (generation === navigationGen.current) store.getState().setIsLoading(false);
      }
    },
    [clearPreview, fileSend, store],
  );

  const selectFile = useCallback(
    async (path: string, _isDir: boolean) => {
      if (store.getState().selectedFile === path && store.getState().fileContent !== null) return;
      const previewGen = ++filePreviewGenRef.current;
      setPreviewError(null);
      store.getState().setSelectedFile(path);
      store.getState().setSelectedDirectory(null);
      // Do not let the previous file's MIME type determine the new preview
      // while its content is being fetched (e.g. a PDF -> .tex transition).
      store.getState().setFileContent(null);
      store.getState().setDirectoryTree(null);
      const ext = path.split('.').pop()?.toLowerCase() || '';
      if (MEDIA_EXTENSIONS.has(ext)) {
        store.getState().setFileContent({
          path,
          content: '',
          mime_type: ext === 'pdf' ? 'application/pdf' : ext,
          encoding: 'binary',
          size: 0,
          truncated: false,
        });
        return;
      }
      try {
        const resp = await fileSend('read_file', { root: currentPath, path });
        // Focus can move again before the request completes. Only the latest
        // request may update the preview.
        if (filePreviewGenRef.current === previewGen && store.getState().selectedFile === path) {
          store.getState().setFileContent(resp.payload as unknown as FileContent);
        }
      } catch {
        if (filePreviewGenRef.current === previewGen)
          setPreviewError('Can’t preview this file. Check the path and permissions.');
      }
    },
    [fileSend, currentPath, store],
  );

  const selectDir = useCallback(
    async (path: string, depth?: number) => {
      const previewGen = ++filePreviewGenRef.current;
      setPreviewError(null);
      store.getState().setSelectedFile(null);
      store.getState().setFileContent(null);
      store.getState().setSelectedDirectory(path);
      store.getState().setDirectoryTree(null);
      const resolvedDepth = depth ?? store.getState().treeDepth;
      try {
        const resp = await fileSend('list_tree', { root: path, path: '.', max_depth: resolvedDepth, max_items: 200 });
        if (filePreviewGenRef.current === previewGen) {
          store.getState().setDirectoryTree(resp.payload as unknown as TreeNode);
        }
      } catch (e) {
        if (filePreviewGenRef.current === previewGen) setPreviewError(`Can’t preview this folder. ${folderReason(e)}`);
      }
    },
    [fileSend, store],
  );

  const enterGitMode = useCallback(
    async (path: string, view: GitView = 'status') => {
      // Reloading removes the focused Status button until the repository is known.
      if (isComparison(store.getState().gitView)) rootRef.current?.focus({ preventScroll: true });
      const gen = ++gitGenRef.current;
      store.getState().setIsGitMode(true);
      store.getState().setGitView(view);
      store.getState().setGitFocusedIndex(0);
      store.getState().setGitLogFocusedIndex(0);
      store.getState().setGitStatus(null);
      store.getState().setGitLog(null);
      store.getState().setGitDiff(null);
      store.getState().setGitCommitDiff(null);
      if (isComparison(view)) return;
      try {
        const resp = await fileSend('git_status', { path, include_diff_stats: true });
        if (gen !== gitGenRef.current) return;
        const status = resp.payload as unknown as GitStatusResult;
        store.getState().setGitStatus(status);
        if (status.is_repo) {
          const logResp = await fileSend('git_log', { path, max_count: 200 });
          if (gen !== gitGenRef.current) return;
          store.getState().setGitLog(logResp.payload as unknown as GitLogResult);
        } else {
          store.getState().setGitLog({ commits: [], truncated: false });
        }
      } catch (e) {
        if (gen !== gitGenRef.current) return;
        console.error('git mode load failed:', e);
        pendingGitPopupRef.current = null;
        store.getState().setIsGitMode(false);
      }
    },
    [fileSend, store],
  );

  // Set the filter, focusing the first match.
  const applyFilterQuery = useCallback(
    (query: string) => {
      const st = store.getState();
      st.setFilterQuery(query);
      if (st.isGitMode && st.gitView === 'log') st.setGitLogFocusedIndex(0);
      else if (st.isGitMode) st.setGitFocusedIndex(0);
      else st.setFocusedIndex(0);
    },
    [store],
  );

  // The entry focused when the file filter opened, restored if it closes without a match.
  const filterOriginRef = useRef<string | null>(null);
  const openFileFilter = useCallback(() => {
    const st = store.getState();
    filterOriginRef.current =
      listedEntries(st.entries, st.showDotFiles, st.showIgnored, '')[st.focusedIndex]?.name ?? null;
    st.setIsFilterActive(true);
  }, [store]);

  // Close the file filter, keeping the focused entry selected in the full list.
  const closeFileFilter = useCallback(() => {
    const st = store.getState();
    const name =
      listedEntries(st.entries, st.showDotFiles, st.showIgnored, st.filterQuery)[st.focusedIndex]?.name ??
      filterOriginRef.current;
    st.setIsFilterActive(false);
    const index = listedEntries(st.entries, st.showDotFiles, st.showIgnored, '').findIndex((e) => e.name === name);
    st.setFocusedIndex(Math.max(index, 0));
  }, [store]);

  function browseFolder(path: string) {
    if (isFilterActive) closeFileFilter();
    void navigate(path);
  }

  // Close the log filter, keeping the focused commit selected in the full list.
  const closeLogFilter = useCallback(() => {
    const st = store.getState();
    const commits = st.gitLog?.commits ?? [];
    const focused = filterGitLog(commits, st.filterQuery)[st.gitLogFocusedIndex];
    st.setIsFilterActive(false);
    if (focused) st.setGitLogFocusedIndex(Math.max(commits.indexOf(focused), 0));
  }, [store]);

  // Close the status filter, keeping the focused entry (or its folded section) selected.
  const closeStatusFilter = useCallback(() => {
    const st = store.getState();
    const status = st.gitStatus;
    const focused = status
      ? visibleGitItems(status, st.gitExpandedSections, true, st.filterQuery)[st.gitFocusedIndex]
      : undefined;
    st.setIsFilterActive(false);
    if (!status || !focused) return;
    const items = computeGitItems(status, st.gitExpandedSections);
    const exact = items.findIndex(
      (item) => item.kind === focused.kind && item.section === focused.section && item.path === focused.path,
    );
    const header = items.findIndex((item) => item.kind === 'section-header' && item.section === focused.section);
    st.setGitFocusedIndex(Math.max(exact !== -1 ? exact : header, 0));
  }, [store]);

  const exitGitMode = useCallback(() => {
    store.getState().setIsGitMode(false);
    store.getState().setGitView('status');
    store.getState().setGitLog(null);
    store.getState().setGitDiff(null);
    store.getState().setGitCommitDiff(null);
    onClose();
  }, [onClose, store]);

  // Staging can replace the tapped row with a different file or a whole section.
  const updateIndexStatus = useCallback(
    (status: GitStatusResult, path?: string) => {
      const st = store.getState();
      st.setGitStatus(status);
      if (!touch || !path || !st.gitStatus || st.isFilterActive || st.gitView !== 'status') return;
      const focused = computeGitItems(st.gitStatus, st.gitExpandedSections)[st.gitFocusedIndex];
      if (focused?.path !== path) return;
      const items = computeGitItems(status, st.gitExpandedSections);
      const index = items.findIndex((item) => item.path === path);
      if (index !== -1) st.setGitFocusedIndex(index);
      else setPreviewShown(false);
    },
    [touch, store],
  );

  const gitStage = useCallback(
    async (paths: string | string[]) => {
      const gen = gitGenRef.current;
      try {
        for (const path of typeof paths === 'string' ? [paths] : paths) {
          const resp = await fileSend('git_stage', { path, cwd: currentPath });
          if (gen !== gitGenRef.current) return;
          const payload = resp.payload as { status: GitStatusResult };
          updateIndexStatus(payload.status, typeof paths === 'string' ? path : undefined);
        }
      } catch (e) {
        console.error('git_stage failed:', e);
      }
    },
    [fileSend, currentPath, updateIndexStatus],
  );

  const gitUnstage = useCallback(
    async (path: string) => {
      const gen = gitGenRef.current;
      try {
        const resp = await fileSend('git_unstage', { path, cwd: currentPath });
        if (gen !== gitGenRef.current) return;
        const payload = resp.payload as { status: GitStatusResult };
        updateIndexStatus(payload.status, path);
      } catch (e) {
        if (gen === gitGenRef.current)
          useStore.getState().showToast(e instanceof Error ? e.message : String(e), 'error');
      }
    },
    [fileSend, currentPath, updateIndexStatus],
  );

  const gitRunAll = useCallback(
    async (kind: 'stage_all' | 'unstage_all') => {
      const gen = gitGenRef.current;
      try {
        const resp = await fileSend('git_run', { cwd: currentPath, op: { kind } satisfies GitOp });
        if (gen !== gitGenRef.current) return;
        store.getState().setGitStatus((resp.payload as { status: GitStatusResult }).status);
      } catch (e) {
        console.error(`${kind} failed:`, e);
      }
    },
    [fileSend, currentPath, store],
  );

  const gitDiscard = useCallback(
    async (target: PendingDiscard) => {
      const deleted = 'path' in target && target.untracked ? target.path : null;
      const type = deleted !== null ? 'git_delete_untracked' : 'git_discard';
      const gen = gitGenRef.current;
      try {
        const resp = await fileSend(type, {
          ...(deleted !== null ? { path: deleted } : { paths: 'paths' in target ? target.paths : [target.path] }),
          cwd: currentPath,
        });
        if (gen !== gitGenRef.current) return;
        const payload = resp.payload as { status: GitStatusResult };
        store.getState().setGitStatus(payload.status);
        setPreviewShown(false);
        if (deleted !== null && store.getState().gitDiff?.path === deleted) store.getState().setGitDiff(null);
      } catch (e) {
        console.error(`${type} failed:`, e);
        useStore.getState().showToast(e instanceof Error ? e.message : String(e), 'error');
      }
    },
    [fileSend, currentPath, store],
  );

  // Apply the status returned by a history-changing operation and reload the log.
  const applyGitChange = useCallback(
    async (status: GitStatusResult, gen: number) => {
      if (gen !== gitGenRef.current) return;
      store.getState().setGitStatus(status);
      store.getState().setGitDiff(null);
      store.getState().setGitCommitDiff(null);
      try {
        const logResp = await fileSend('git_log', { path: currentPath, max_count: 200 });
        if (gen !== gitGenRef.current) return;
        store.getState().setGitLog(logResp.payload as unknown as GitLogResult);
      } catch (e) {
        console.error('git_log refresh failed:', e);
      }
    },
    [fileSend, currentPath, store],
  );

  const gitCommit = useCallback(
    async (subject: string, body: string) => {
      const gen = gitGenRef.current;
      try {
        const resp = await fileSend('git_commit', { subject, body, cwd: currentPath });
        await applyGitChange((resp.payload as { status: GitStatusResult }).status, gen);
      } catch (e) {
        console.error('git_commit failed:', e);
        throw e;
      }
    },
    [fileSend, currentPath, applyGitChange],
  );

  const gitLoadRefs = useCallback(
    async (worktrees: boolean) => {
      const resp = await fileSend('git_refs', { cwd: currentPath, worktrees });
      return resp.payload as unknown as GitRefsResult;
    },
    [fileSend, currentPath],
  );

  const gitRun = useCallback(
    async (op: GitOp) => {
      const gen = gitGenRef.current;
      const resp = await fileSend('git_run', { cwd: currentPath, op });
      const payload = resp.payload as { status: GitStatusResult; output: string };
      await applyGitChange(payload.status, gen);
      return payload.output;
    },
    [fileSend, currentPath, applyGitChange],
  );

  const gitRunWorktree = useCallback(
    async (op: WorktreeOp) => {
      const gen = gitGenRef.current;
      const resp = await fileSend('git_worktree', { cwd: currentPath, session_id: sessionId, op });
      // No status when the op visits the worktree, which closes the browser.
      const payload = resp.payload as { status: GitStatusResult | null; output: string };
      if (payload.status) await applyGitChange(payload.status, gen);
      return payload.output;
    },
    [fileSend, currentPath, sessionId, applyGitChange],
  );

  const removeFiles = useCallback(
    async (paths: string[], permanent: boolean) => {
      const type = permanent ? 'delete_file' : 'trash_file';
      let removed = false;
      for (const path of paths) {
        try {
          await fileSend(type, { root: currentPath, path });
          removed = true;
        } catch (e) {
          useStore.getState().showToast(e instanceof Error ? e.message : String(e), 'error');
        }
      }
      if (!removed) return;
      setPreviewShown(false);
      store.getState().clearSelection();
      await navigate(currentPath);
    },
    [fileSend, currentPath, navigate, store],
  );

  const pasteEntries = useCallback(async () => {
    const reg = store.getState().yankRegister;
    if (!reg || reg.paths.length === 0) return;
    const dest = store.getState().currentPath;
    try {
      if (reg.mode === 'cut') {
        await fileSend('move_entries', { paths: reg.paths, dest });
        store.getState().setYankRegister(null);
      } else {
        await fileSend('copy_entries', { paths: reg.paths, dest });
      }
    } catch (e) {
      console.error('paste failed:', e);
    }
    store.getState().clearSelection();
    await navigate(dest);
  }, [fileSend, navigate, store]);

  const createEntry = useCallback(
    async (name: string) => {
      await fileSend('create_entry', { root: currentPath, name });
      // Focus the top-level entry that was created
      const top = name.split('/').find((part) => part !== '');
      await navigate(currentPath, top);
    },
    [fileSend, currentPath, navigate],
  );

  const commitRename = useCallback(
    async (newName: string) => {
      const { pendingRename } = store.getState();
      if (!pendingRename || !newName.trim()) {
        store.getState().setPendingRename(null);
        return;
      }
      const dir = pendingRename.path.slice(0, pendingRename.path.lastIndexOf('/') + 1);
      const to = dir + newName.trim();
      if (to === pendingRename.path) {
        store.getState().setPendingRename(null);
        return;
      }
      try {
        await fileSend('rename_file', { from: pendingRename.path, to });
      } catch (e) {
        console.error('rename_file failed:', e);
      }
      store.getState().setPendingRename(null);
      await navigate(currentPath, newName.trim());
    },
    [fileSend, currentPath, navigate, store],
  );

  useLayoutEffect(() => {
    if (pendingRename) {
      setRenameValue(pendingRename.name);
      renameInputRef.current?.focus();
    }
  }, [pendingRename]);

  const gitItem = useMemo(() => {
    if (!isGitMode || gitView !== 'status' || !gitStatus) return undefined;
    return visibleGitItems(gitStatus, gitExpandedSections, isFilterActive, filterQuery)[gitFocusedIndex];
  }, [isGitMode, gitView, gitStatus, gitExpandedSections, isFilterActive, filterQuery, gitFocusedIndex]);
  const actions = useMemo(() => statusActions(gitStatus, gitItem), [gitStatus, gitItem]);
  const gitPreviewPath = gitItem?.path;
  const gitPreviewStaged = gitItem?.section === 'staged';

  // Auto-preview the focused item's diff. A new status may change it; a filter alone doesn't.
  useEffect(() => {
    if (!gitPreviewPath) {
      store.getState().setGitDiff(null);
      return;
    }
    const gen = ++gitPreviewGenRef.current;
    fileSend('git_diff', {
      path: gitPreviewPath,
      staged: gitPreviewStaged,
      cwd: currentPath,
      ignore_all_space: ignoreAllSpace,
      context_lines: diffContext,
    }).then(
      (resp) => {
        if (gitPreviewGenRef.current === gen) {
          const diff = resp.payload as unknown as FileDiff;
          const shown = store.getState().gitDiff;
          // An unchanged diff keeps its rows, which may be many.
          if (shown?.path !== diff.path || JSON.stringify(shown) !== JSON.stringify(diff)) {
            store.getState().setGitDiff(diff);
          }
        }
      },
      () => {},
    );
  }, [gitPreviewPath, gitPreviewStaged, gitStatus, fileSend, currentPath, ignoreAllSpace, diffContext, store]);

  const gitPreviewCommitId = useMemo(() => {
    if (!isGitMode || gitView !== 'log' || !gitLog) return undefined;
    return filterGitLog(gitLog.commits, isFilterActive ? filterQuery : '')[gitLogFocusedIndex]?.id;
  }, [isGitMode, gitView, gitLog, isFilterActive, filterQuery, gitLogFocusedIndex]);

  // gitLog: a history change clears the diff before reloading the log.
  useEffect(() => {
    if (!gitPreviewCommitId) {
      store.getState().setGitCommitDiff(null);
      return;
    }

    const gen = ++gitCommitPreviewGenRef.current;
    // Keep the shown diff while only the context changes.
    if (store.getState().gitCommitDiff?.commit_id !== gitPreviewCommitId) store.getState().setGitCommitDiff(null);
    fileSend('git_commit_diff', { commit_id: gitPreviewCommitId, cwd: currentPath, context_lines: diffContext }).then(
      (resp) => {
        if (gitCommitPreviewGenRef.current === gen) {
          const diff = resp.payload as unknown as GitCommitDiffResult;
          const shown = store.getState().gitCommitDiff;
          if (shown?.commit_id !== diff.commit_id || JSON.stringify(shown) !== JSON.stringify(diff)) {
            store.getState().setGitCommitDiff(diff);
          }
        }
      },
      () => {},
    );
  }, [gitPreviewCommitId, gitLog, fileSend, currentPath, diffContext, store]);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const startPath = cwd || '/';
    store.getState().setCurrentPath(startPath);
    if (isComparison(fileBrowserInitialMode)) {
      store.getState().setIsFilterActive(false);
      store.getState().setSearchMode('off');
      setBrowserReady(true);
      return;
    }
    const focusFile = fileBrowserInitialMode === 'files' ? (fileBrowserFocusFile ?? undefined) : undefined;
    if (focusFile) {
      store.getState().setIsFilterActive(false);
      store.getState().setSearchMode('off');
    }
    void navigate(startPath, focusFile).then(() => setBrowserReady(true));
  }, [cwd, fileBrowserFocusFile, fileBrowserInitialMode, navigate, store]);

  useEffect(() => {
    if (!browserReady) return;
    if (fileBrowserInitialMode === 'git' || isComparison(fileBrowserInitialMode)) {
      void enterGitMode(currentPath, fileBrowserInitialMode === 'git' ? 'status' : fileBrowserInitialMode);
    } else {
      store.getState().setIsGitMode(false);
      store.getState().setGitDiff(null);
    }
  }, [browserReady, currentPath, enterGitMode, fileBrowserInitialMode, store]);

  const insertPath = useCallback(
    (path: string) => {
      send({ type: 'write_pane_input', session_id: sessionId, pane_id: paneId, text: path });
      onClose();
    },
    [send, onClose, sessionId, paneId],
  );

  const closeQuery = useCallback(() => {
    if (searchMode !== 'off') store.getState().setSearchMode('off');
    else if (!isGitMode) closeFileFilter();
    else if (gitView === 'log') closeLogFilter();
    else closeStatusFilter();
  }, [searchMode, isGitMode, gitView, store, closeFileFilter, closeLogFilter, closeStatusFilter]);

  // The last file the server was asked about, and whether Open runs its opener.
  const [openTarget, setOpenTarget] = useState<{ path: string; onServer: boolean } | null>(null);
  const openTargetRef = useRef(openTarget);
  openTargetRef.current = openTarget;
  const openingRef = useRef(new Set<string>());
  const [launches, setLaunches] = useState<Launch[]>([]);
  useEffect(() => {
    setLaunches((launches) => launches.filter((launch) => launch.state === 'pending'));
  }, [currentPath, isGitMode]);

  const openPath = useCallback(
    async (path: string, isDir: boolean, line?: number) => {
      if (isDir) {
        send({ type: 'change_directory', pane_id: paneId, path });
        onClose();
        return;
      }
      if (openingRef.current.has(path)) return;
      openingRef.current.add(path);
      // Binary files go to the server's opener instead of the editor.
      const target = openTargetRef.current;
      const onServer = target?.path === path && target.onServer;
      const report = (state: Launch['state'], reason?: string) =>
        setLaunches((launches) => withLaunch(launches, { path, state, reason }));
      if (onServer) report('pending');
      try {
        const resp = await fileSend('open_if_binary', { root: currentPath, path });
        const { launch } = resp.payload as unknown as OpenIfBinaryResult;
        if (launch) {
          report(launch);
          return;
        }
      } catch (e) {
        // Until the label check answers, the file may be binary.
        const isText = target?.path === path && !onServer;
        if (!(e instanceof FileConnectionError)) report('failed', e instanceof Error ? e.message : String(e));
        else if (rootRef.current)
          report(
            'failed',
            `Connection lost before the server answered. ${isText ? 'Try again.' : 'It may still open there.'}`,
          );
        else if (!isText)
          useStore.getState().showToast(`No answer about opening \`${fileName(path)}\``, 'error', {
            body: 'Files closed first. The file may still open on the server.',
          });
        return;
      } finally {
        openingRef.current.delete(path);
      }
      if (onServer) setLaunches((launches) => launches.filter((launch) => launch.path !== path));
      // Shows the surface before closing, so the pane doesn't reclaim focus.
      openInEditor(send, paneId, path, line ?? null);
      onClose();
    },
    [send, fileSend, currentPath, onClose, paneId],
  );

  // A Git filter leaves the file list behind it alone.
  const renderedQuery = isFilterActive && !isGitMode ? filterQuery : '';
  const visible = useMemo(
    () => listedEntries(entries, showDotFiles, showIgnored, renderedQuery),
    [entries, showDotFiles, showIgnored, renderedQuery],
  );

  const focusedEntry = searchMode === 'off' ? visible[focusedIndex] : undefined;
  const focusedResult: { path: string } | undefined =
    searchMode === 'off' ? undefined : (searchMode === 'files' ? searchResults : contentSearchResults)[focusedIndex];
  // Keep the loading state of a directory being listed.
  const nothingFocused = !focusedEntry && !focusedResult && (searchMode !== 'off' || !isLoading);

  // Auto-preview focused entry (file, directory, or search result). Depend on
  // the entry, not the filtered list: every key makes a new one, and clearing
  // the preview on each one makes React throw after 50 fast keys.
  useEffect(() => {
    if (nothingFocused) clearPreview();
    else if (focusedResult) selectFile(focusedResult.path, false);
    else if (focusedEntry) {
      const fullPath = joinPath(currentPath, focusedEntry.name);
      if (focusedEntry.is_dir) selectDir(fullPath, treeDepth);
      else selectFile(fullPath, false);
    }
  }, [
    nothingFocused,
    focusedEntry,
    focusedResult,
    entries, // A new listing clears the preview, even of a search result.
    currentPath,
    treeDepth,
    searchMode,
    selectFile,
    selectDir,
    clearPreview,
  ]);

  // Ask what Open would do with the selected file, so its label says so first.
  // Media and large files have no loaded content to tell from.
  const gitOpenPath = !isFilterActive && actions.open && gitItem?.path ? worktreePath(gitStatus, gitItem.path) : null;
  const openFilePath = isGitMode
    ? gitOpenPath
    : (focusedResult?.path ?? (focusedEntry && !focusedEntry.is_dir ? joinPath(currentPath, focusedEntry.name) : null));
  const previewPath = isGitMode ? gitPreviewPath : openFilePath;
  const opensOnServer = !!openFilePath && openTarget?.path === openFilePath && openTarget.onServer;
  const connected = fileConnectionState === 'connected';
  useEffect(() => {
    if (!openFilePath || !connected) return;
    let current = true;
    fileSend('opens_on_server', { root: currentPath, path: openFilePath }).then(
      (resp) => {
        const onServer = (resp.payload as { opens_on_server: boolean }).opens_on_server;
        if (current) setOpenTarget({ path: openFilePath, onServer });
      },
      () => {},
    );
    return () => {
      current = false;
    };
    // A new listing or status can follow a change to the file.
  }, [openFilePath, connected, currentPath, entries, gitStatus, fileSend]);

  // Track whether this pane is the active one, and focus/blur accordingly
  const allSessions = useStore((s) => s.allSessions);
  const activePaneId = (() => {
    const session = allSessions.find((s) => s.id === sessionId);
    if (!session) return null;
    const win = session.windows[session.active_window];
    return win?.panes[win.active_pane]?.id ?? null;
  })();
  const isActive = activePaneId === paneId;
  // Hint taps type their key, as the keyboard would.
  const selectPane = useCallback(() => {
    if (!isActive) send({ type: 'select_pane', session_id: sessionId, pane_id: paneId });
  }, [isActive, send, sessionId, paneId]);
  const pressHint = usePressHint(rootRef, selectPane);

  const expandActions = useCallback((open: boolean) => {
    // Run action shortcuts from the list, even when a button had keyboard focus.
    if (!open) rootRef.current?.focus({ preventScroll: true });
    setMoreActions(open);
  }, []);
  const prevIsActive = useRef(false);
  useEffect(() => {
    const wasActive = prevIsActive.current;
    prevIsActive.current = isActive;
    if (isActive && !wasActive) {
      const id = window.setTimeout(() => rootRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
  }, [isActive]);

  const onViewerMouseDown = useViewerFocus(rootRef, isActive, selectPane);

  // Auto-focus on mount.
  useEffect(() => {
    const id = window.setTimeout(() => rootRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);

  // Keyboard handler — only active while this overlay (or a child) has focus.
  useEffect(() => {
    // Until the status loads, a popup key waits for it to confirm a repo.
    const openGitPopupKey = (e: KeyboardEvent) => {
      const kind = GIT_POPUP_KEYS[e.key];
      if (!kind || e.ctrlKey || e.metaKey || e.altKey || (gitStatus && !gitStatus.is_repo)) return false;
      e.preventDefault();
      if (!gitStatus) pendingGitPopupRef.current = kind;
      else if (popupAvailable(kind, gitStatus)) setGitPopup(kind);
      return true;
    };
    const navigateRow = (index: number) => {
      const state = store.getState();
      const current = !isGitMode
        ? state.focusedIndex
        : gitView === 'log'
          ? state.gitLogFocusedIndex
          : state.gitFocusedIndex;
      if (index === current) state.revealRow();
      else if (!isGitMode) state.setFocusedIndex(index);
      else if (gitView === 'log') state.setGitLogFocusedIndex(index);
      else state.setGitFocusedIndex(index);
    };
    const handler = (e: KeyboardEvent) => {
      // A fresh press past an end wraps; a held key stops there.
      const step = (index: number, delta: number, count: number) => stepIndex(index, delta, count, !e.repeat);
      if (commitModalOpen || createModalOpen || gitPopup || !rootRef.current?.contains(document.activeElement)) return;
      if (activatesViewerButton(e)) return;

      if (document.activeElement?.hasAttribute('data-native-keys')) {
        if (['Enter', ' ', 'Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
        // A list shortcut can remove the button before the next key.
        rootRef.current.focus({ preventScroll: true });
      }
      if (touch) {
        const button = document.activeElement instanceof HTMLButtonElement;
        if (e.key === 'Tab' && (button || moreActions || pendingDiscard || pendingDelete)) return;
      }

      if (moreActions) {
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
        expandActions(false);
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      if (pendingRename) {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          store.getState().setPendingRename(null);
        } else if (e.key === 'Enter' && document.activeElement === renameInputRef.current) {
          e.stopPropagation();
          e.preventDefault();
          commitRename(renameValue);
        }
        return;
      }

      // Let the global keybinding handler consume prefix sequences.
      if (useStore.getState().prefixActive) return;

      // A filter can open, change selection and close before React renders.
      const { isFilterActive, filterQuery, focusedIndex, gitFocusedIndex, gitLogFocusedIndex } = store.getState();

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (pendingDiscard) {
          setPendingDiscard(null);
        } else if (pendingDelete) {
          setPendingDelete(null);
        } else if (narrow && previewShown) {
          setPreviewShown(false);
        } else if (previewFullscreen) {
          store.getState().setPreviewFullscreen(false);
        } else if (selectedPaths.size > 0) {
          store.getState().clearSelection();
        } else if (searchMode !== 'off' || isFilterActive) {
          closeQuery();
        } else if (isGitMode) {
          exitGitMode();
        } else if (store.getState().yankRegister) {
          store.getState().setYankRegister(null);
        } else {
          onClose();
        }
        return;
      }

      // The list can stay open after Enter, so a held key would open again.
      if (e.key === 'Enter' && e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (pendingDiscard) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'y' || e.key === 'Y') {
          setPendingDiscard(null);
          gitDiscard(pendingDiscard);
        } else if (e.key === 'n' || e.key === 'N') {
          setPendingDiscard(null);
        }
        return;
      }

      if (pendingDelete) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'y' || e.key === 'Y') {
          const { paths, permanent } = pendingDelete;
          setPendingDelete(null);
          removeFiles(paths, permanent);
        } else if (e.key === 'n' || e.key === 'N') {
          setPendingDelete(null);
        }
        return;
      }

      if (isFilterActive && (e.key === 'Backspace' || (e.key.length === 1 && !e.metaKey && !e.ctrlKey))) {
        if (document.activeElement === filterInputRef.current) return;
        e.preventDefault();
        applyFilterQuery(e.key === 'Backspace' ? filterQuery.slice(0, -1) : filterQuery + e.key);
        return;
      }

      if (
        e.key === 'm' &&
        !narrow &&
        !branchChanges &&
        !isFilterActive &&
        searchMode === 'off' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        store.getState().setPreviewFullscreen(!previewFullscreen);
        return;
      }

      if (scrollViewerHints(e, rootRef.current)) return;
      if (!touch && !isFilterActive && searchMode === 'off' && e.key === '?' && !isChord(e)) {
        e.preventDefault();
        if (!e.repeat) setKeysOpen((open) => !open);
        return;
      }

      // Git mode keybindings
      if (isGitMode) {
        if (!isFilterActive && !isChord(e) && e.key === 'B' && (stepRange || gitStatus?.is_repo)) {
          e.preventDefault();
          // The focused list or commit preview is about to disappear.
          rootRef.current?.focus({ preventScroll: true });
          store.getState().setGitView('branch');
          return;
        }
        if (branchChanges) {
          if (e.ctrlKey && (e.key === 'd' || e.key === 'u')) {
            e.preventDefault();
            scrollFilePreview(e.key === 'd' ? 1 : -1);
          } else if (!isChord(e) && ['s', 'o', '+', '-', '0', 'q'].includes(e.key)) {
            e.preventDefault();
            if (e.key === 's') void enterGitMode(currentPath);
            if (e.key === 'o') void enterGitMode(currentPath, 'log');
            if (['+', '-', '0'].includes(e.key)) setDiffContext((lines) => nextDiffContext(e.key, lines));
            if (e.key === 'q') exitGitMode();
          }
          return;
        }
        if (gitView === 'log') {
          const visibleCommits = filterGitLog(gitLog?.commits ?? [], isFilterActive ? filterQuery : '');
          const lastIndex = Math.max(visibleCommits.length - 1, 0);

          if (isFilterActive) {
            if (e.key === 'Enter') {
              e.preventDefault();
              closeLogFilter();
              return;
            }
            if (!e.ctrlKey && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          }

          if (openGitPopupKey(e)) return;

          if (e.ctrlKey && e.key === 'd') {
            e.preventDefault();
            scrollFilePreview(1);
            return;
          }
          if (e.ctrlKey && e.key === 'u') {
            e.preventDefault();
            scrollFilePreview(-1);
            return;
          }
          if (e.ctrlKey && e.key === 'n') {
            e.preventDefault();
            navigateRow(step(gitLogFocusedIndex, 1, visibleCommits.length));
            return;
          }
          if (e.ctrlKey && e.key === 'p') {
            e.preventDefault();
            navigateRow(step(gitLogFocusedIndex, -1, visibleCommits.length));
            return;
          }

          if (isChord(e)) return;
          switch (e.key) {
            case 'j':
            case 'ArrowDown':
              e.preventDefault();
              navigateRow(step(gitLogFocusedIndex, 1, visibleCommits.length));
              break;
            case 'k':
            case 'ArrowUp':
              e.preventDefault();
              navigateRow(step(gitLogFocusedIndex, -1, visibleCommits.length));
              break;
            case '/':
              e.preventDefault();
              store.getState().setIsFilterActive(true);
              store.getState().setGitLogFocusedIndex(0);
              break;
            case 'g':
              e.preventDefault();
              navigateRow(0);
              break;
            case 'G':
              e.preventDefault();
              navigateRow(lastIndex);
              break;
            case 's':
              e.preventDefault();
              store.getState().setGitView('status');
              store.getState().setGitCommitDiff(null);
              break;
            case '+':
            case '-':
            case '0':
              e.preventDefault();
              setDiffContext((lines) => nextDiffContext(e.key, lines));
              break;
            case 'q':
              e.preventDefault();
              exitGitMode();
              break;
          }
          return;
        }

        const items = gitStatus ? visibleGitItems(gitStatus, gitExpandedSections, isFilterActive, filterQuery) : [];
        const count = items.length;
        const actions = statusActions(gitStatus, items[gitFocusedIndex]);

        if (isFilterActive) {
          if (e.key === 'Enter') {
            e.preventDefault();
            closeStatusFilter();
            return;
          }
          if (!e.ctrlKey && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        }

        if (openGitPopupKey(e)) return;

        if (e.ctrlKey && e.key === 'd') {
          e.preventDefault();
          scrollFilePreview(1);
          return;
        }
        if (e.ctrlKey && e.key === 'u') {
          e.preventDefault();
          scrollFilePreview(-1);
          return;
        }
        if (e.ctrlKey && e.key === 'n') {
          e.preventDefault();
          navigateRow(step(gitFocusedIndex, 1, count));
          return;
        }
        if (e.ctrlKey && e.key === 'p') {
          e.preventDefault();
          navigateRow(step(gitFocusedIndex, -1, count));
          return;
        }

        if (isChord(e)) return;
        switch (e.key) {
          case 'j':
          case 'ArrowDown':
            e.preventDefault();
            navigateRow(step(gitFocusedIndex, 1, count));
            break;
          case 'k':
          case 'ArrowUp':
            e.preventDefault();
            navigateRow(step(gitFocusedIndex, -1, count));
            break;
          case 'Tab': {
            e.preventDefault();
            const item = items[gitFocusedIndex];
            if (item?.kind === 'section-header') {
              store.getState().toggleGitSection(item.section);
            }
            break;
          }
          case 'h':
          case 'ArrowLeft': {
            e.preventDefault();
            const item = items[gitFocusedIndex];
            if (item && gitExpandedSections.has(item.section)) {
              store.getState().toggleGitSection(item.section);
              if (item.kind === 'file') {
                const header = items.findIndex((i) => i.kind === 'section-header' && i.section === item.section);
                store.getState().setGitFocusedIndex(Math.max(header, 0));
              }
            }
            break;
          }
          case 'o':
            e.preventDefault();
            store.getState().setGitView('log');
            store.getState().setGitDiff(null);
            break;
          case 'l':
          case 'ArrowRight': {
            e.preventDefault();
            const item = items[gitFocusedIndex];
            if (item?.kind === 'section-header' && !gitExpandedSections.has(item.section)) {
              store.getState().toggleGitSection(item.section);
            }
            break;
          }
          case 's': {
            e.preventDefault();
            const item = items[gitFocusedIndex];
            if (!actions.stage) break;
            if (item?.kind === 'file' && item.path) {
              gitStage(item.path);
            } else if (item?.kind === 'section-header' && gitStatus) {
              if (item.section === 'unstaged') {
                gitStage(gitStatus.unstaged.map((entry) => entry.path));
              } else if (item.section === 'untracked') {
                gitStage([...gitStatus.untracked]);
              }
            }
            break;
          }
          case 'u': {
            e.preventDefault();
            const item = items[gitFocusedIndex];
            if (actions.unstage && item?.path) {
              gitUnstage(item.path);
            }
            break;
          }
          case 'S':
            e.preventDefault();
            if (actions.tracked) gitRunAll('stage_all');
            break;
          case 'U':
            e.preventDefault();
            if (actions.commit) gitRunAll('unstage_all');
            break;
          case 'd': {
            e.preventDefault();
            const item = items[gitFocusedIndex];
            if (actions.discard && item?.path) {
              setPendingDiscard({ path: item.path, untracked: item.section === 'untracked' });
            }
            break;
          }
          case 'D':
            e.preventDefault();
            if (actions.tracked && gitStatus)
              setPendingDiscard({ paths: gitStatus.unstaged.map((entry) => entry.path) });
            break;
          case 'w':
            e.preventDefault();
            setIgnoreAllSpace((enabled) => !enabled);
            break;
          case '+':
          case '-':
          case '0':
            e.preventDefault();
            setDiffContext((lines) => nextDiffContext(e.key, lines));
            break;
          case 'Enter': {
            e.preventDefault();
            const item = items[gitFocusedIndex];
            if (actions.open && item?.path) {
              const line = gitDiff?.path === item.path ? gitDiff.hunks[0]?.new_start : undefined;
              openPath(worktreePath(gitStatus, item.path), false, line);
            }
            break;
          }
          case 'g':
            e.preventDefault();
            navigateRow(0);
            break;
          case 'q':
            e.preventDefault();
            exitGitMode();
            break;
          case 'c':
            e.preventDefault();
            if (actions.commit) setCommitModalOpen(true);
            else if (gitStatus?.is_repo) useStore.getState().showToast('Nothing staged', 'info');
            break;
          case 'G':
            e.preventDefault();
            navigateRow(count - 1);
            break;
          case '/':
            e.preventDefault();
            store.getState().setIsFilterActive(true);
            break;
        }
        return;
      }

      // Search mode keybindings
      if (searchMode !== 'off') {
        const results = searchMode === 'files' ? searchResults : contentSearchResults;
        if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
          e.preventDefault();
          store.getState().setFocusedIndex(step(focusedIndex, 1, results.length));
          return;
        }
        if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
          e.preventDefault();
          store.getState().setFocusedIndex(step(focusedIndex, -1, results.length));
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          store.getState().setSearchMode(searchMode === 'files' ? 'content' : 'files');
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          const result = results[focusedIndex] as (FileSearchResult | SearchResult) | undefined;
          if (result) {
            if (e.ctrlKey) {
              insertPath(result.path);
            } else {
              const line = searchMode === 'content' ? ((result as SearchResult).line ?? undefined) : undefined;
              openPath(result.path, false, line);
            }
          }
          return;
        }
        // Let all other keys go to the input inside FileSearch
        return;
      }

      const query = isFilterActive ? filterQuery : '';
      const rows = query === renderedQuery ? visible : listedEntries(entries, showDotFiles, showIgnored, query);
      if (isFilterActive && e.key !== 'Enter') {
        const down = e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n');
        if (down || e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
          e.preventDefault();
          const next = step(focusedIndex, down ? 1 : -1, rows.length);
          navigateRow(next);
          return;
        }
        if (!e.ctrlKey) return;
      }

      const focusedEntry = rows[focusedIndex];
      const focusedFullPath = focusedEntry ? joinPath(currentPath, focusedEntry.name) : null;

      if (e.ctrlKey && e.key === 'n') {
        e.preventDefault();
        if (focusedEntry?.is_dir && focusedFullPath) {
          const newDepth = treeDepth + 1;
          store.getState().setTreeDepth(newDepth);
          selectDir(focusedFullPath, newDepth);
        } else {
          navigateRow(step(focusedIndex, 1, rows.length));
        }
        return;
      }
      if (e.ctrlKey && e.key === 'p') {
        e.preventDefault();
        if (focusedEntry?.is_dir && focusedFullPath) {
          const newDepth = Math.max(1, treeDepth - 1);
          store.getState().setTreeDepth(newDepth);
          selectDir(focusedFullPath, newDepth);
        } else {
          navigateRow(step(focusedIndex, -1, rows.length));
        }
        return;
      }
      if (e.ctrlKey && e.key === 'd') {
        e.preventDefault();
        scrollFilePreview(1);
        return;
      }
      if (e.ctrlKey && e.key === 'u') {
        e.preventDefault();
        scrollFilePreview(-1);
        return;
      }

      if (isChord(e)) return;
      switch (e.key) {
        case 'j':
        case 'ArrowDown':
          e.preventDefault();
          navigateRow(step(focusedIndex, 1, rows.length));
          break;
        case 'k':
        case 'ArrowUp':
          e.preventDefault();
          navigateRow(step(focusedIndex, -1, rows.length));
          break;
        case ' ': {
          // Toggle selection on focused entry, advance cursor
          e.preventDefault();
          if (!focusedFullPath) break;
          store.getState().toggleSelectedPath(focusedFullPath);
          navigateRow(Math.min(focusedIndex + 1, rows.length - 1));
          break;
        }
        case 'Enter': {
          e.preventDefault();
          if (isFilterActive) e.stopPropagation();
          if (!focusedEntry || !focusedFullPath) break;
          // Closing the filter leaves a narrow window's preview.
          if (isFilterActive && !(narrow && previewShown)) closeFileFilter();
          if (e.ctrlKey) {
            insertPath(focusedFullPath);
          } else {
            openPath(focusedFullPath, focusedEntry.is_dir);
          }
          break;
        }
        case 'l':
        case 'ArrowRight': {
          e.preventDefault();
          if (!focusedEntry || !focusedFullPath) break;
          if (focusedEntry.is_dir) {
            navigate(focusedFullPath);
          } else {
            selectFile(focusedFullPath, false);
          }
          break;
        }
        case 'h':
        case 'ArrowLeft':
        case 'Backspace': {
          e.preventDefault();
          const basename = currentPath.slice(currentPath.lastIndexOf('/') + 1);
          navigate(getParent(currentPath), basename || undefined);
          break;
        }
        case '/':
          e.preventDefault();
          setFolderError((error) => (error?.retained ? null : error));
          openFileFilter();
          break;
        case 'f':
        case 's':
          e.preventDefault();
          setFolderError((error) => (error?.retained ? null : error));
          store.getState().setSearchMode(e.key === 's' ? 'content' : 'files');
          break;
        case '.':
          e.preventDefault();
          store.getState().setShowDotFiles(!showDotFiles);
          break;
        case 'i':
          e.preventDefault();
          store.getState().setShowIgnored(!showIgnored);
          break;
        case 'w':
          e.preventDefault();
          store.getState().setWrapLines(!store.getState().wrapLines);
          break;
        case 'v':
          e.preventDefault();
          if (renderedKind(store.getState().selectedFile, store.getState().fileContent))
            store.getState().setPreviewSource(!store.getState().previewSource);
          break;
        case 'g':
          e.preventDefault();
          navigateRow(0);
          break;
        case 'G':
          e.preventDefault();
          navigateRow(rows.length - 1);
          break;
        case '~':
          e.preventDefault();
          navigate('~');
          break;
        case 'q':
          e.preventDefault();
          onClose();
          break;
        case 'a':
          e.preventDefault();
          setCreateModalOpen(true);
          break;
        case 'r': {
          // Rename focused entry
          e.preventDefault();
          if (!focusedEntry || !focusedFullPath) break;
          store.getState().setPendingRename({ path: focusedFullPath, name: focusedEntry.name });
          break;
        }
        case 'y': {
          // Yank (copy) — selected set or focused entry
          e.preventDefault();
          const paths = selectedPaths.size > 0 ? Array.from(selectedPaths) : focusedFullPath ? [focusedFullPath] : [];
          if (paths.length === 0) break;
          store.getState().setYankRegister({ paths, mode: 'copy' });
          break;
        }
        case 'x': {
          // Cut — selected set or focused entry
          e.preventDefault();
          const paths = selectedPaths.size > 0 ? Array.from(selectedPaths) : focusedFullPath ? [focusedFullPath] : [];
          if (paths.length === 0) break;
          store.getState().setYankRegister({ paths, mode: 'cut' });
          break;
        }
        case 'p': {
          // Paste yank register into current directory
          e.preventDefault();
          pasteEntries();
          break;
        }
        case 'd': {
          e.preventDefault();
          if (!focusedEntry && selectedPaths.size === 0) break;
          const paths = selectedPaths.size > 0 ? Array.from(selectedPaths) : focusedFullPath ? [focusedFullPath] : [];
          const names = paths.map((p) => p.slice(p.lastIndexOf('/') + 1));
          setPendingDelete({ paths, names, permanent: false });
          break;
        }
        case 'D': {
          e.preventDefault();
          if (!focusedEntry && selectedPaths.size === 0) break;
          const paths = selectedPaths.size > 0 ? Array.from(selectedPaths) : focusedFullPath ? [focusedFullPath] : [];
          const names = paths.map((p) => p.slice(p.lastIndexOf('/') + 1));
          setPendingDelete({ paths, names, permanent: true });
          break;
        }
      }
    };

    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [
    visible,
    renderedQuery,
    entries,
    currentPath,
    showDotFiles,
    showIgnored,
    isGitMode,
    gitView,
    branchChanges,
    gitStatus,
    gitLog,
    gitDiff,
    gitExpandedSections,
    treeDepth,
    navigate,
    selectFile,
    selectDir,
    insertPath,
    openPath,
    onClose,
    enterGitMode,
    exitGitMode,
    touch,
    moreActions,
    expandActions,
    closeQuery,
    applyFilterQuery,
    openFileFilter,
    closeFileFilter,
    gitStage,
    gitUnstage,
    gitRunAll,
    gitDiscard,
    gitCommit,
    removeFiles,
    pendingDiscard,
    pendingDelete,
    narrow,
    previewShown,
    previewFullscreen,
    commitModalOpen,
    gitPopup,
    createModalOpen,
    pendingRename,
    renameValue,
    commitRename,
    setIgnoreAllSpace,
    setDiffContext,
    selectedPaths,
    yankRegister,
    pasteEntries,
    searchMode,
    searchResults,
    contentSearchResults,
    store,
  ]);

  const selectionTokens = !isFilterActive && !isGitMode && (selectedPaths.size > 0 || yankRegister) && (
    <>
      {selectedPaths.size > 0 && <Token color="blue">{`${selectedPaths.size} selected`}</Token>}
      {yankRegister && (
        <Token>{`${yankRegister.paths.length} ${yankRegister.mode === 'cut' ? 'to move' : 'to copy'}`}</Token>
      )}
    </>
  );

  const diffContextHint: Hint = { keys: ['+', '-', '0'], label: `context: ${diffContext}` };

  const queryRows = searchMode === 'off' ? visible : searchMode === 'files' ? searchResults : contentSearchResults;
  function queryHints(): Hint[] {
    const hints: Hint[] = [];
    if (queryRows.length) hints.push({ keys: ['up', 'down'], label: 'navigate' });
    if (queryRows[focusedIndex]) {
      const open = searchMode === 'off' ? 'open/cd' : searchMode === 'content' ? 'open at line' : 'open';
      hints.push(
        { keys: ['enter'], label: opensOnServer ? SERVER_OPEN : open },
        { keys: ['ctrl+enter'], label: 'insert path' },
      );
      if (searchMode === 'off') hints.push({ keys: ['ctrl+d', 'ctrl+u'], label: 'scroll' });
    }
    if (searchMode !== 'off') {
      const targets =
        narrow && !queryRows.length
          ? { files: 'content', content: 'files' }
          : { files: 'content search', content: 'file search' };
      hints.push({ keys: ['tab'], label: targets[searchMode] });
    }
    return hints;
  }

  function gitKeys(): ViewerKeys | Hint[] {
    if (gitStatus && !gitStatus.is_repo) return [];
    if (isFilterActive) return [{ keys: ['up', 'down'], label: 'navigate' }];
    const scroll = { keys: ['ctrl+d', 'ctrl+u'], label: 'scroll diff' };
    const branch = { keys: ['B'], label: 'Branch changes', disabled: !gitStatus?.is_repo };
    const status = { keys: ['s'], label: 'status' };
    const log = { keys: ['o'], label: 'log' };
    if (branchChanges) {
      return {
        shortcuts: ['s', 'o', 'ctrl+d', '+', 'B'],
        groups: {
          Move: [{ ...scroll, disabled: missingDefault }],
          Changes: [{ ...diffContextHint, disabled: missingDefault }],
          Repository: [{ ...branch, disabled: !stepRange }],
          View: [status, log],
        },
      };
    }
    const repository = Object.entries(GIT_POPUP_KEYS).flatMap(([key, kind]) =>
      kind ? [{ keys: [key], label: kind, disabled: !gitStatus || !popupAvailable(kind, gitStatus) }] : [],
    );
    const maximize = { keys: ['m'], label: 'maximize', disabled: narrow };
    const filter = { keys: ['/'], label: 'filter' };
    const ends = { keys: ['g', 'G'], label: 'top/bottom' };
    if (gitView === 'log') {
      const empty = !gitLog?.commits.length;
      return {
        shortcuts: ['j', 'ctrl+d', '/', 's', 'B', 'b'],
        groups: {
          Move: [
            { keys: ['j', 'k'], label: 'navigate commits', disabled: empty },
            { ...ends, disabled: empty },
            { ...scroll, disabled: empty },
          ],
          Changes: [{ ...diffContextHint, disabled: empty }],
          Repository: repository,
          View: [filter, status, branch, maximize],
        },
      };
    }
    const header = gitItem?.kind === 'section-header';
    const file = gitItem?.kind === 'file';
    const unfolded = gitItem && gitExpandedSections.has(gitItem.section);
    return {
      shortcuts: gitItem ? ['s', 'u', 'd', 'c', 'enter', 'b', 'P', '/'] : ['b', 'f', 'F', 'P', '/', 'o'],
      groups: {
        Move: [
          { keys: ['j', 'k'], label: 'navigate', disabled: !gitItem },
          { ...ends, disabled: !gitItem },
          { keys: ['tab'], label: 'toggle section', disabled: !header },
          { keys: ['h'], label: 'fold', disabled: !unfolded },
          { keys: ['l'], label: 'unfold', disabled: !header || unfolded },
          { ...scroll, disabled: !file },
        ],
        Changes: [
          { keys: ['enter'], label: opensOnServer ? SERVER_OPEN : 'open', disabled: !actions.open },
          { keys: ['s'], label: header ? 'stage section' : 'stage', disabled: !actions.stage },
          { keys: ['S'], label: 'stage tracked', disabled: !actions.tracked },
          { keys: ['u'], label: 'unstage', disabled: !actions.unstage },
          { keys: ['U'], label: 'unstage all', disabled: !actions.commit },
          {
            keys: ['d'],
            label: actions.untracked && actions.discard ? 'delete' : 'discard',
            disabled: !actions.discard,
          },
          { keys: ['D'], label: 'discard all', disabled: !actions.tracked },
          { keys: ['c'], label: 'commit', disabled: !actions.commit },
        ],
        Repository: repository,
        View: [
          filter,
          log,
          branch,
          maximize,
          { keys: ['w'], label: ignoreAllSpace ? 'ignore whitespace: on' : 'ignore whitespace: off', disabled: !file },
          { ...diffContextHint, disabled: !file },
        ],
      },
    };
  }

  function fileKeys(): ViewerKeys {
    const entry = visible[focusedIndex];
    const empty = !entry && !selectedPaths.size;
    const kind = renderedKind(selectedFile, fileContent);
    return {
      shortcuts: ['enter', 'space', '/', 'f', 'y', 'r', 'a'],
      groups: {
        Move: [
          { keys: ['j', 'k'], label: 'navigate', disabled: !entry },
          { keys: ['g', 'G'], label: 'top/bottom', disabled: !entry },
          { keys: ['l'], label: 'into', disabled: !entry },
          { keys: ['h'], label: 'up' },
          { keys: ['~'], label: 'home' },
          { keys: ['ctrl+n', 'ctrl+p'], label: entry?.is_dir ? `depth (${treeDepth})` : 'navigate', disabled: !entry },
          { keys: ['ctrl+d', 'ctrl+u'], label: 'scroll', disabled: !entry },
        ],
        File: [
          { keys: ['enter'], label: opensOnServer ? SERVER_OPEN : 'open/cd', disabled: !entry },
          { keys: ['space'], label: 'select', disabled: !entry },
          { keys: ['ctrl+enter'], label: 'insert path', disabled: !entry },
          { keys: ['y'], label: 'copy', disabled: empty },
          { keys: ['x'], label: 'cut', disabled: empty },
          { keys: ['p'], label: 'paste', disabled: !yankRegister },
          { keys: ['a'], label: 'add' },
          { keys: ['r'], label: 'rename', disabled: !entry },
          { keys: ['d'], label: 'trash', disabled: empty },
          { keys: ['D'], label: 'delete', disabled: empty },
        ],
        Find: [
          { keys: ['/'], label: 'filter' },
          { keys: ['f', 's'], label: 'search' },
        ],
        View: [
          { keys: ['.'], label: 'dotfiles' },
          { keys: ['i'], label: 'gitignored' },
          { keys: ['m'], label: 'maximize', disabled: narrow },
          { keys: ['w'], label: wrapLines ? 'wrap: on' : 'wrap: off' },
          {
            keys: ['v'],
            label: kind ? `${kind}: ${previewSource ? 'source' : 'rendered'}` : 'source',
            disabled: !kind,
          },
        ],
      },
    };
  }

  const querying = isFilterActive || searchMode !== 'off';
  const permanent =
    pendingDelete?.permanent || (pendingDiscard && 'untracked' in pendingDiscard && pendingDiscard.untracked);
  const confirmLabel = permanent ? 'Delete' : pendingDiscard ? 'Discard' : 'Move to trash';
  const listBeside = !narrow && !previewFullscreen;

  return (
    <ViewerPanel
      ref={rootRef}
      tabIndex={-1}
      className="flex flex-col"
      fontSize={fontSize}
      onMouseDown={onViewerMouseDown}
      onPointerDownCapture={(event) => {
        // Dragging out of an input sends the click to a common ancestor.
        pressStartedInPrompt.current = !!(event.target as Element).closest('[data-file-hints]');
      }}
      onClickCapture={(event) => {
        const target = event.target as Element;
        if (moreActions && !target.closest('[data-file-actions]')) setMoreActions(false);
        if (prompting && !(event.detail && pressStartedInPrompt.current) && !target.closest('[data-file-hints]')) {
          store.getState().setPendingRename(null);
          setPendingDelete(null);
          setPendingDiscard(null);
        }
      }}
    >
      <ViewerPanel
        className="flex items-center gap-1 sm:gap-3 pointer-coarse:gap-1 min-w-0 flex-none px-1 sm:px-3 py-1.5 pointer-coarse:px-1 pointer-coarse:py-1"
        data-loading-header
        edge="bottom"
      >
        <div className="flex min-w-0 flex-1 overflow-hidden">
          <Breadcrumb onNavigate={navigate} singleLine={narrow || touch} />
        </div>
        {(fileConnectionState === 'connecting' || fileConnectionState === 'reconnecting') && (
          // Beside Branch changes, the text would leave no room for the path.
          <LoadingText compact={touch || (narrow && isGitMode)}>
            {CONNECTION_STATE_LABEL[fileConnectionState]}
          </LoadingText>
        )}
        {isFilterActive && !touch && (
          <Text
            variant="supporting"
            color="secondary"
            className="min-w-0 max-w-[50%] max-h-[20dvh] overflow-auto wrap-anywhere"
          >
            Filter:{' '}
            <Text variant="supporting" color="primary">
              {filterQuery || '…'}
            </Text>
          </Text>
        )}
        {!touch && selectionTokens}
        <ViewerPanel plain={touch} className="contents">
          {touch && !editing && !branchChanges && (!isGitMode || gitStatus?.is_repo) && (
            <>
              <Button size="sm" className="min-h-11" onClick={() => pressHint('/')}>
                Filter
              </Button>
              {!isGitMode && (
                <Button size="sm" className="min-h-11" onClick={() => pressHint('f')}>
                  Search
                </Button>
              )}
            </>
          )}
          {isGitMode && !prompting && (branchChanges || gitStatus?.is_repo) && !isFilterActive && (
            <Button
              size="sm"
              variant="secondary"
              className={touch ? 'min-h-11' : undefined}
              aria-label={gitView === 'branch' ? 'Status' : 'Branch changes'}
              onClick={() =>
                gitView === 'branch' ? void enterGitMode(currentPath) : store.getState().setGitView('branch')
              }
            >
              {/* Leaves the path more room. */}
              {gitView === 'branch' ? 'Status' : narrow ? 'Branch' : 'Branch changes'}
            </Button>
          )}
        </ViewerPanel>
        <IconButton
          className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          label="Close file browser"
          tooltip={isGitMode ? 'Close file browser' : 'Close file browser (q)'}
          icon={<X />}
          variant="ghost"
          size="sm"
          onClick={onClose}
        />
      </ViewerPanel>

      {folderError && (
        <ViewerPanel className="flex gap-2 items-center max-h-[30%] flex-none px-3 py-1" edge="bottom" plain>
          <div role="alert" className="min-w-0 flex-1 self-stretch overflow-auto wrap-anywhere">
            <Text as="div" color="error">
              <StateDot shape="error" className="me-1.5 align-middle" />
              Can’t open {folderError.path === '~' ? 'Home' : <FolderPath path={folderError.path} />}.{' '}
              {folderError.reason}
            </Text>
            {folderError.retained && (
              <div>
                Still showing <FolderPath path={currentPath} />.
              </div>
            )}
          </div>
          <Button
            data-native-keys
            className="pointer-coarse:min-h-11"
            size="sm"
            onClick={() => {
              rootRef.current?.focus();
              void navigate(folderError.path, folderError.focusTarget);
            }}
          >
            Retry
          </Button>
        </ViewerPanel>
      )}
      {touch && selectionTokens && (
        <ViewerPanel className="flex gap-2 flex-wrap flex-none px-2 py-1" plain>
          {selectionTokens}
        </ViewerPanel>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 items-stretch overflow-hidden">
        <div
          className={clsx(
            'flex flex-col',
            'min-h-0 min-w-0 overflow-hidden',
            narrow ? 'flex-1' : 'flex-none',
            narrow && previewShown && 'hidden',
            (previewFullscreen || branchChanges) && 'hidden',
          )}
          style={narrow ? undefined : { width: `${sidebarRatio * 100}%` }}
        >
          {isGitMode ? (
            <>
              <GitModeHeader />
              {gitView === 'log' ? (
                <GitHistory onPreview={narrow ? showPreview : undefined} />
              ) : (
                <GitStatus onPreview={narrow ? showPreview : undefined} />
              )}
            </>
          ) : (
            <>
              <div className={searchMode === 'off' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                {folderError && !folderError.retained ? (
                  <Placeholder>Choose another folder or retry.</Placeholder>
                ) : (
                  <FileTree
                    onActions={touch && !editing ? () => setMoreActions(true) : undefined}
                    fileSend={fileSend}
                    onNavigate={browseFolder}
                    onPreview={narrow ? showPreview : undefined}
                  />
                )}
              </div>
              {searchMode !== 'off' && (
                <FileSearch
                  fileSend={fileSend}
                  connected={fileConnectionState === 'connected'}
                  currentPath={currentPath}
                  focusedIndex={focusedIndex}
                  onPreview={narrow ? showPreview : undefined}
                />
              )}
            </>
          )}
        </div>
        {!narrow && !previewFullscreen && !branchChanges && (
          <ResizeHandle label="Resize sidebar" onPointerDown={onDividerPointerDown} />
        )}
        <div
          className={clsx(
            'flex flex-col',
            'file-preview-scroll file-preview-content min-h-0 min-w-0 flex-1',
            narrow && !previewShown && !branchChanges && 'hidden',
          )}
        >
          {(narrow || previewPath) && !branchChanges && (
            <ViewerPanel className="flex items-center min-w-0 flex-none px-1" edge="bottom">
              {narrow && (
                <IconButton
                  className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  label="Back to list"
                  icon={<ChevronLeft />}
                  variant="ghost"
                  size="sm"
                  onClick={() => setPreviewShown(false)}
                />
              )}
              {previewPath && (
                <Text as="div" variant="supporting" color="primary" className="min-w-0 px-1 py-1">
                  <FilePath path={previewPath} />
                </Text>
              )}
            </ViewerPanel>
          )}
          {branchChanges ? (
            <BranchChanges
              onMissingDefault={setMissingDefault}
              step={stepRange}
              key={JSON.stringify([currentPath, stepRange])}
              cwd={currentPath}
              context={diffContext}
            />
          ) : isGitMode && gitView === 'log' ? (
            <GitCommitDiffPreview isListShown={listBeside} />
          ) : !isGitMode && previewError ? (
            <Placeholder isError>
              {previewError}
              {opensOnServer && <ServerOpenNote />}
            </Placeholder>
          ) : (
            <FilePreview
              visible={!narrow || previewShown}
              fileSend={fileSend}
              isListShown={listBeside}
              opensOnServer={opensOnServer}
            />
          )}
        </div>
      </div>

      {touch && isFilterActive && (
        <ViewerPanel className="flex flex-none px-3 py-1" edge="top">
          <TextInput
            ref={filterInputRef}
            autoCapitalize="off"
            autoCorrect="off"
            label="Filter"
            hideLabel
            value={filterQuery}
            onChange={applyFilterQuery}
            autoComplete="off"
            placeholder="Filter…"
            className="min-w-0 flex-1"
          />
        </ViewerPanel>
      )}
      {actions.needsCommit && !prompting && !isFilterActive && (
        <ViewerPanel plain role="status" className="flex-none px-3 py-1">
          <Text color="secondary">Unstaging one file requires a first commit.</Text>
        </ViewerPanel>
      )}
      <LaunchStatus
        launches={launches}
        onDismiss={() => {
          rootRef.current?.focus({ preventScroll: true });
          setLaunches([]);
        }}
      />
      {touch && !prompting ? (
        <TouchActions
          entry={visible[focusedIndex]}
          missingDefault={missingDefault}
          gitItem={gitItem}
          hasResult={!!queryRows[focusedIndex]}
          opensOnServer={opensOnServer}
          canShowSource={!!renderedKind(selectedFile, fileContent)}
          ignoreAllSpace={ignoreAllSpace}
          diffContext={diffContext}
          narrow={narrow}
          expanded={moreActions}
          onExpand={expandActions}
          press={pressHint}
          closeQuery={closeQuery}
          restoreFocus={() => rootRef.current?.focus({ preventScroll: true })}
          onBrowse={browseFolder}
        />
      ) : prompting ? (
        <ViewerPanel
          className="flex flex-none flex-wrap items-center gap-x-4.5 gap-y-1 px-3 py-1 max-h-[70%] overflow-y-auto"
          data-file-hints
          edge="top"
        >
          {pendingRename ? (
            // Keys wrap below a narrow screen's input.
            <div className="flex gap-3 items-center flex-wrap w-full gap-y-1">
              <TextInput
                ref={renameInputRef}
                autoCapitalize="off"
                autoCorrect="off"
                label="Rename"
                hideLabel
                value={renameValue}
                onChange={setRenameValue}
                className="min-w-52 flex-1"
              />
              {touch ? (
                <ViewerPanel className="flex gap-2 ml-auto" plain>
                  <Button className="min-h-11" onClick={() => store.getState().setPendingRename(null)}>
                    Cancel
                  </Button>
                  <Button className="min-h-11" variant="primary" onClick={() => commitRename(renameValue)}>
                    Rename
                  </Button>
                </ViewerPanel>
              ) : (
                <>
                  <KeyHint keys={['enter']} label="confirm" onPress={() => commitRename(renameValue)} />
                  <KeyHint keys={['esc']} label="cancel" onPress={pressHint} />
                </>
              )}
            </div>
          ) : (
            <>
              <Text variant="supporting" color="primary">
                {pendingDiscard
                  ? 'paths' in pendingDiscard
                    ? 'Discard all unstaged changes to '
                    : pendingDiscard.untracked
                      ? 'Permanently delete untracked file '
                      : 'Discard changes to '
                  : pendingDelete!.permanent
                    ? 'Permanently delete '
                    : 'Move to trash '}
                <Text variant="supporting" color="yellow" className="wrap-anywhere">
                  {pendingDiscard
                    ? 'paths' in pendingDiscard
                      ? `${pendingDiscard.paths.length} ${pendingDiscard.paths.length === 1 ? 'file' : 'files'}`
                      : pendingDiscard.path
                    : pendingDelete!.names.length === 1
                      ? pendingDelete!.names[0]
                      : `${pendingDelete!.names.length} items`}
                </Text>
                ?
              </Text>
              {touch ? (
                <ViewerPanel className="flex gap-2 ml-auto" plain>
                  <Button className="min-h-11" onClick={() => pressHint('n')}>
                    Cancel
                  </Button>
                  <Button className="min-h-11" variant="destructive" onClick={() => pressHint('y')}>
                    {confirmLabel}
                  </Button>
                </ViewerPanel>
              ) : (
                <>
                  <KeyHint keys={['y']} label="confirm" onPress={pressHint} />
                  <KeyHint keys={['n']} label="cancel" onPress={pressHint} />
                </>
              )}
            </>
          )}
        </ViewerPanel>
      ) : (
        <ViewerHints
          data-file-hints
          hints={isGitMode ? gitKeys() : querying ? queryHints() : fileKeys()}
          close={
            querying
              ? {
                  keys: isGitMode ? ['enter', 'esc'] : ['esc'],
                  label: searchMode === 'off' ? 'close filter' : 'exit search',
                }
              : { keys: ['esc', 'q'], label: isGitMode ? 'exit git' : 'close' }
          }
          expanded={keysOpen}
          onPress={pressHint}
        />
      )}

      {/* Modals keep the regular UI scale, not the terminal-sized one. */}
      <ViewerPanel plain className="contents">
        <CreateEntryModal open={createModalOpen} onOpenChange={handleCreateModalOpenChange} onCreate={createEntry} />
        <GitCommitModal open={commitModalOpen} onOpenChange={handleCommitModalOpenChange} onCommit={gitCommit} />
        <GitPopup
          kind={gitPopup}
          sessionId={sessionId}
          paneId={paneId}
          onClose={closeGitPopup}
          onLeave={onClose}
          loadRefs={gitLoadRefs}
          run={gitRun}
          runWorktree={gitRunWorktree}
        />
      </ViewerPanel>
    </ViewerPanel>
  );
}

/** Status paths are relative to the worktree root. */
function worktreePath(status: GitStatusResult | null, path: string) {
  return status?.workdir ? `${status.workdir}/${path}` : path;
}

function popupAvailable(kind: GitPopupKind, status: GitStatusResult) {
  if (!status.is_repo) return false;
  if (kind === 'pull') return canPull(status);
  if (kind === 'fetch' || kind === 'push') return status.has_remotes;
  return true;
}

const GIT_POPUP_KEYS: Partial<Record<string, GitPopupKind>> = {
  b: 'branch',
  f: 'fetch',
  F: 'pull',
  P: 'push',
  z: 'stash',
  // Magit's worktree key.
  '%': 'worktree',
};

const DEFAULT_DIFF_CONTEXT = 3;
const MAX_DIFF_CONTEXT = 50;

/** Magit's `+`/`-`/`0` diff context keys. */
function nextDiffContext(key: string, lines: number): number {
  if (key === '+') return Math.min(lines + 1, MAX_DIFF_CONTEXT);
  if (key === '-') return Math.max(lines - 1, 0);
  return DEFAULT_DIFF_CONTEXT;
}

const SERVER_OPEN = 'open on server';
