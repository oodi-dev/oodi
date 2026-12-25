import { FilePath } from './FilePath';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { FileWarning } from 'lucide-react';
import type { EditorViewOp, PaneEditor as PaneEditorState } from '../generated/protocol';
import type { PaneEditor } from '../lib/nativeEditor/paneEditor';
import type { SearchPanelHandle } from '../lib/nativeEditor/searchPanel';
import { EditorSearch } from './EditorSearch';
import type { EditorAppearance } from '../lib/nativeEditor/theme';
import { onReveal } from '../lib/nativeEditor/reveal';
import { registerEditorCommands } from '../lib/nativeEditor/registry';
import { IS_MAC } from '../lib/nvimKeys';
import { editorConnection } from '../lib/nativeEditor/connection';
import type { BufferSummary, LspServerStatus } from '../generated/protocol';
import { ClientConfig, LayoutRect } from '../state/types';
import { ClientMessage } from '../protocol/messages';
import { recentWindowsCover, useStore } from '../state/store';
import { runAction } from '../hooks/useKeybindings';
import { WhichKey } from './WhichKey';
import { STARTUP_THEME } from '../state/startupTheme';
import { surfaceStyle } from '../state/layout';
import { usePaneMotion } from '../lib/paneMotion';
import { getTerminalFontFamily, getTerminalFontSize, getTerminalFontWeight } from '../state/configDefaults';
import { buildFontFamily, terminalTransparency } from './TerminalPane';
import { ProgressCard } from './ProgressCard';
import { lspProgress, type LspProgress } from '../lib/nativeEditor/lspProgress';
import { Banner } from '../ui/Banner';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { EmptyState } from '../ui/EmptyState';
import { LoadingText } from '../ui/LoadingText';
import { ContextMenu, Menu, MenuItem } from '../ui/Menu';
import { StateDot, type DotShape } from '../ui/StateDot';
import { Tab, TabList, TabPanel, Tabs } from '../ui/Tabs';
import { Text } from '../ui/Text';

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1) || path;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A language server's status-line dot: ready, busy (`$/progress`), starting, not responding, or failed. */
function serverDot(server: LspServerStatus): {
  state: string;
  shape: DotShape;
  text: string;
} {
  if (server.state === 'failed') {
    return { state: 'failed', shape: 'error', text: server.message ?? 'failed' };
  }
  if (server.state === 'starting') return { state: 'starting', shape: 'pending', text: 'starting' };
  if (server.unresponsive) return { state: 'unresponsive', shape: 'attention', text: 'not responding' };
  const work = server.progress[0];
  if (work) {
    const text = [work.title, work.message, work.percent != null && `${work.percent}%`].filter(Boolean).join(' ');
    return { state: 'busy', shape: 'info', text: text || 'working' };
  }
  return { state: 'ready', shape: 'success', text: 'ready' };
}

/**
 * The native editor over a pane, as the server's `PaneEditor` describes it.
 * Without a `rect`, it fills its container, as on an epic's page.
 */
export function NativeEditor({
  paneId,
  state,
  rect,
  visible,
  focused,
  zoomed,
  config,
  send,
  onActivate,
}: {
  paneId: string;
  state: PaneEditorState;
  rect?: LayoutRect;
  visible: boolean;
  /** The pane is the active one. */
  focused: boolean;
  zoomed?: boolean;
  config: ClientConfig | null;
  send: (msg: ClientMessage) => void;
  onActivate: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  usePaneMotion(rootRef, rect ?? null, contentRef);
  const [editor, setEditor] = useState<PaneEditor | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [, changed] = useReducer((n: number) => n + 1, 0);
  const [closing, setClosing] = useState<string | null>(null);
  const recentWindowsCovered = useStore(recentWindowsCover);
  const [search, setSearch] = useState<SearchPanelHandle | null>(null);
  const [buffers, setBuffers] = useState<BufferSummary[]>([]);
  useEffect(() => editorConnection.subscribeBuffers(setBuffers), []);
  const [servers, setServers] = useState<LspServerStatus[]>([]);
  const [progress, setProgress] = useState<LspProgress[]>([]);
  useEffect(
    () =>
      editorConnection.onLspStatus((servers) => {
        setServers(servers);
        setProgress((prev) => lspProgress(prev, servers, Date.now()));
      }),
    [],
  );
  // Drop finished cards as they expire.
  useEffect(() => {
    const times = progress.map((p) => p.expires).filter(Number.isFinite);
    if (!times.length) return;
    const id = window.setTimeout(
      () => setProgress((prev) => prev.filter((p) => p.expires > Date.now())),
      Math.max(0, Math.min(...times) - Date.now()) + 16,
    );
    return () => window.clearTimeout(id);
  }, [progress]);
  // Unsaved files this pane doesn't show, as when their pane closed.
  const unsaved = buffers.filter((b) => b.dirty && !state.files.includes(b.path));
  const modalOpen = useStore(
    (s) => !!s.overlay || s.settingsOpen || s.fileBrowserOpen || s.goToOpen || recentWindowsCover(s),
  );
  const theme = config?.theme ?? STARTUP_THEME;
  const appearance: EditorAppearance = useMemo(
    () => ({
      theme,
      fontFamily: buildFontFamily(getTerminalFontFamily(config)),
      fontSize: getTerminalFontSize(config),
      fontWeight: getTerminalFontWeight(config),
      transparent: terminalTransparency(config),
      dark: config?.color_mode !== 'light',
    }),
    [theme, config],
  );
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;

  const op = (op: EditorViewOp) => send({ type: 'editor_view', pane_id: paneId, op });
  const opRef = useRef(op);
  opRef.current = op;

  const navigate = useNavigate();
  // A mapping to an oodi action: run it for this pane's session.
  const action = (name: string) => {
    const session = useStore
      .getState()
      .allSessions.find((s) => s.windows.some((w) => w.panes.some((p) => p.id === paneId)));
    if (session) runAction(name, session.id, send, (to) => navigate(`/s/${encodeURIComponent(to)}`));
  };
  const actionRef = useRef(action);
  actionRef.current = action;

  // Hiding an editor with open files keeps it mounted. Retry a failed import on return.
  useEffect(() => {
    if (visible) setLoadFailed(false);
  }, [visible]);

  useEffect(() => {
    if (loadFailed) return;
    let disposed = false;
    let created: PaneEditor | null = null;
    const mount = ({ PaneEditor }: typeof import('../lib/nativeEditor/paneEditor')) => {
      if (disposed || !hostRef.current) return;
      created = new PaneEditor(hostRef.current, paneId, appearanceRef.current, {
        changed,
        hide: () => opRef.current({ kind: 'hide' }),
        error: (message) => useStore.getState().showToast(message, 'error'),
        open: (path, line) => opRef.current({ kind: 'open', path, line: line ?? null }),
        cycle: (step) => opRef.current({ kind: 'cycle', step }),
        close: (path, force) => closeRef.current(path, force),
        closeOthers: () => closeOthersRef.current(),
        action: (name) => actionRef.current(name),
        // A file switch can mount the next file's panel before the last one's goes.
        search: (handle, open) => setSearch((shown) => (open ? handle : shown === handle ? null : shown)),
      });
      setEditor(created);
    };
    void import('../lib/nativeEditor/paneEditor').then(mount, () => {
      if (!disposed) setLoadFailed(true);
    });
    return () => {
      disposed = true;
      created?.destroy();
    };
  }, [paneId, loadFailed]);

  const filesKey = state.files.join('\n');
  useEffect(() => {
    editor?.setFiles(state.files, state.active);
  }, [editor, filesKey, state.active]);

  useEffect(() => {
    editor?.setAppearance(appearance);
  }, [editor, appearance]);

  useEffect(() => {
    if (editor) editor.formatOnSave = !!config?.format_on_save;
  }, [editor, config?.format_on_save]);

  useEffect(() => {
    editor?.setVim(!!config?.vim_mode);
  }, [editor, config?.vim_mode]);

  useEffect(() => {
    editor?.setVirtualText(!!config?.virtual_text);
  }, [editor, config?.virtual_text]);

  useEffect(() => {
    editor?.setSoftWrap(config?.soft_wrap ?? true);
  }, [editor, config?.soft_wrap]);

  useEffect(() => {
    editor?.setKeys(
      config?.vim_binds ?? [],
      config?.vim_groups ?? [],
      config?.vim_timeout ?? 1000,
      config?.which_key ?? true,
    );
  }, [editor, config?.vim_binds, config?.vim_groups, config?.vim_timeout, config?.which_key]);

  useEffect(() => {
    editor?.setVisible(visible);
  }, [editor, visible]);

  useEffect(() => {
    if (!editor || !visible) return;
    return registerEditorCommands(paneId, (action) => editor.command(action));
  }, [editor, paneId, visible]);

  useEffect(() => {
    if (!editor) return;
    return onReveal(paneId, ({ path, line }) => editor.reveal(path, line));
  }, [editor, paneId]);

  // Take focus when the pane is active, and back after a modal closes.
  useEffect(() => {
    if (!editor || !visible || !focused || modalOpen) return;
    const id = window.setTimeout(() => editor.focus(), 0);
    return () => window.clearTimeout(id);
  }, [editor, visible, focused, modalOpen, state.active]);

  // The banners' buttons go once they act; the editor takes focus back.
  const refocused = (done: Promise<unknown> | undefined) => {
    editor?.focus();
    return done;
  };

  const active = state.active;
  const promptServers = (active && editor?.status(active)?.servers.join(',')) || '';
  // Language server prompts show over the editor that would act on them.
  useEffect(() => {
    if (!editor || !visible || !focused || !promptServers) return;
    return editor.showPrompts(promptServers.split(',').map(Number));
  }, [editor, visible, focused, promptServers]);

  const status = active && editor ? editor.status(active) : null;
  const lsp = status ? servers.filter((s) => status.servers.includes(s.id)) : [];
  const work = status ? progress.filter((p) => status.servers.includes(p.server)) : [];
  /** Whether closing `path` here would leave unsaved changes in no pane. */
  const losesChanges = (path: string) =>
    !!editor?.status(path)?.dirty &&
    // Another pane showing the file keeps its unsaved changes.
    !useStore
      .getState()
      .allSessions.some((s) =>
        s.windows.some((w) => w.panes.some((p) => p.id !== paneId && p.editor.files.includes(path))),
      );
  /** Close `path`, asking about unsaved changes; true if it closes without asking. */
  const close = (path: string, force = false) => {
    if (!losesChanges(path)) op({ kind: 'close', path });
    else if (force) void editor?.revert(path).then(() => op({ kind: 'close', path }));
    else {
      setClosing(path);
      return false;
    }
    return true;
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  /** Close the files `which` picks out from `keep` (the active file by default), keeping unsaved ones open. */
  const closeOthers = (keep = state.active, which: 'others' | 'right' = 'others') => {
    if (!keep) return;
    const at = state.files.indexOf(keep);
    const others = state.files.filter((path, i) => path !== keep && (which === 'others' || i > at));
    const kept = others.filter(losesChanges);
    if (keep !== state.active) op({ kind: 'activate', path: keep });
    for (const path of others) if (!kept.includes(path)) op({ kind: 'close', path });
    if (kept.length)
      useStore.getState().showToast(`Kept ${plural(kept.length, 'file')} with unsaved changes open`, 'info');
  };
  const closeOthersRef = useRef(closeOthers);
  closeOthersRef.current = closeOthers;
  /** The tab right-clicked, for the tab menu. */
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const menuFile = menuPath && state.files.includes(menuPath) ? menuPath : active;

  return (
    <>
      <div
        ref={rootRef}
        className="btm-mono"
        data-editor-pane={paneId}
        inert={!visible}
        aria-hidden={!visible}
        data-pane-tinted={!focused || undefined}
        onMouseDown={() => {
          if (!focused) onActivate();
        }}
        style={surfaceStyle({ rect, visible, focused, zoomed, theme, transparent: appearance.transparent })}
      >
        {/* Held at its final size while the box moves. */}
        <Tabs
          ref={contentRef}
          value={active ?? ''}
          onChange={(path) => op({ kind: 'activate', path })}
          className="absolute inset-0 flex flex-col"
        >
          <div className="btm-sans flex shrink-0 items-center gap-1 pr-1">
            <ContextMenu
              label="File"
              // It shrinks, so the tabs scroll in it.
              className="min-w-0"
              disabled={!state.files.length}
              // Not on a tab: the active file's. Tabs set their own first.
              onContextMenu={(event) => {
                if (!(event.target as Element).closest('[role="tab"]')) setMenuPath(active);
              }}
              onTouchStart={(event) => {
                if (!(event.target as Element).closest('[role="tab"]')) setMenuPath(active);
              }}
              items={
                menuFile && (
                  <>
                    <MenuItem onClick={() => close(menuFile)}>Close</MenuItem>
                    <MenuItem disabled={state.files.length < 2} onClick={() => closeOthers(menuFile)}>
                      Close others
                    </MenuItem>
                    <MenuItem
                      disabled={state.files.indexOf(menuFile) === state.files.length - 1}
                      onClick={() => closeOthers(menuFile, 'right')}
                    >
                      Close to the right
                    </MenuItem>
                  </>
                )
              }
            >
              <TabList label="Open files">
                {state.files.map((path) => (
                  <Tab
                    key={path}
                    value={path}
                    size="sm"
                    unsaved={!!editor?.status(path)?.dirty}
                    onClose={() => close(path)}
                    // Long presses open the menu without a contextmenu event.
                    onContextMenu={() => setMenuPath(path)}
                    onTouchStart={() => setMenuPath(path)}
                  >
                    {basename(path)}
                  </Tab>
                ))}
              </TabList>
            </ContextMenu>
            {unsaved.length > 0 && (
              <Menu
                label="Other unsaved files"
                align="end"
                trigger={
                  <IconButton label="Other unsaved files" size="sm" icon={<FileWarning />} className="ml-auto" />
                }
              >
                {unsaved.map((b) => (
                  <MenuItem
                    key={b.id}
                    description={<span className="wrap-anywhere">{b.path}</span>}
                    onClick={() => op({ kind: 'open', path: b.path, line: null })}
                  >
                    {basename(b.path)}
                  </MenuItem>
                ))}
              </Menu>
            )}
          </div>
          {status && status.disk !== 'same' && (
            <Banner
              status="warning"
              edge
              className="btm-sans shrink-0"
              title={status.disk === 'deleted' ? 'Deleted on disk' : 'Changed on disk'}
              actions={
                status.disk === 'changed' && (
                  <>
                    <Button size="sm" onClick={() => void refocused(editor?.revert())}>
                      Reload
                    </Button>
                    <Button size="sm" onClick={() => void refocused(editor?.save(true))}>
                      Keep mine
                    </Button>
                  </>
                )
              }
            >
              {status.disk === 'deleted'
                ? 'Saving creates the file again.'
                : 'This file has unsaved changes and was also changed outside the editor.'}
            </Banner>
          )}
          {status?.conflict && status.disk === 'same' && (
            <Banner
              status="warning"
              edge
              className="btm-sans shrink-0"
              title="Not saved"
              actions={
                <>
                  <Button size="sm" onClick={() => void refocused(editor?.revert())}>
                    Reload
                  </Button>
                  <Button size="sm" onClick={() => void refocused(editor?.save(true))}>
                    Overwrite
                  </Button>
                </>
              }
            >
              The file changed on disk since it was opened.
            </Banner>
          )}
          {status?.error && (
            <Banner status="error" edge className="btm-sans shrink-0" title="Cannot open">
              {status.error}
            </Banner>
          )}
          <TabPanel value={active ?? ''} className="relative min-h-0 flex-1">
            {/* CodeMirror's own DOM, apart from React's. */}
            <div ref={hostRef} className="absolute inset-0" />
            {loadFailed ? (
              <EmptyState
                compact
                title="Couldn't load the editor"
                description="Reload the page if this keeps happening."
                actions={<Button onClick={() => setLoadFailed(false)}>Try again</Button>}
                className="btm-sans absolute inset-0 justify-center-safe overflow-auto"
              />
            ) : (
              (!editor || (active && status && !status.ready && !status.error)) && (
                <div className="btm-sans absolute inset-0 flex items-center justify-center">
                  <LoadingText size="lg">Opening…</LoadingText>
                </div>
              )
            )}
            {work.length > 0 && (
              <div
                className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col items-end gap-1"
                onMouseDown={(e) => e.preventDefault()}
              >
                {work.map((p) => (
                  <div key={p.id} data-lsp-progress={p.id} className="flex w-full justify-end">
                    <ProgressCard progress={p} />
                  </div>
                ))}
              </div>
            )}
            {editor?.keys.popup && (
              <div
                className="pointer-events-none absolute inset-x-2 bottom-2 z-10"
                onMouseDown={(e) => e.preventDefault()}
              >
                <WhichKey pending={editor.keys.popup} />
              </div>
            )}
            {editor && !active && (
              <EmptyState
                compact
                title="No open files"
                description={`Open one with quick open (${IS_MAC ? '⌘P' : 'Ctrl+P'}) or the file browser (prefix + f).`}
                className="btm-sans absolute inset-0"
              />
            )}
          </TabPanel>
          {active && (
            // A container, so narrow panes drop the least useful items.
            <div className="@container flex shrink-0 items-center gap-3 px-2 py-0.5" data-editor-status>
              {editor?.vimMode && (
                <Text
                  variant="supporting"
                  color="primary"
                  weight="semibold"
                  className="shrink-0 whitespace-nowrap"
                  aria-label="Vim mode"
                >
                  {editor.vimMode}
                </Text>
              )}
              {editor?.keys.showcmd && (
                <Text
                  variant="supporting"
                  color="primary"
                  className="shrink-0 whitespace-nowrap"
                  aria-label="Pending keys"
                >
                  {editor.keys.showcmd}
                </Text>
              )}
              <Text as="div" variant="supporting" className="min-w-0 flex-1">
                <FilePath path={active} />
              </Text>
              {/* Items stay on one line; only server names shrink, and past that it clips. */}
              <div className="flex max-w-[70%] min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap @md:max-w-[80%]">
                {editor?.git && (editor.git.added > 0 || editor.git.changed > 0 || editor.git.removed > 0) && (
                  <Text variant="supporting" tabular aria-label="Changes from the Git index">
                    {[
                      editor.git.added && `+${editor.git.added}`,
                      editor.git.changed && `~${editor.git.changed}`,
                      editor.git.removed && `-${editor.git.removed}`,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  </Text>
                )}
                {editor && (
                  <Text
                    variant="supporting"
                    tabular
                    className={editor.problems.errors || editor.problems.warnings ? '@max-md:hidden' : undefined}
                  >
                    Ln {editor.cursor.line}, Col {editor.cursor.column}
                    {editor.cursor.selected > 0 && ` (${editor.cursor.selected} selected)`}
                  </Text>
                )}
                {editor && (editor.problems.errors > 0 || editor.problems.warnings > 0) && (
                  <Text variant="supporting" tabular>
                    {plural(editor.problems.errors, 'error')}, {plural(editor.problems.warnings, 'warning')}
                  </Text>
                )}
                {lsp.map((server) => {
                  const dot = serverDot(server);
                  const summary = `${server.name}: ${dot.text}`;
                  return (
                    // Narrow panes keep the dot; focus, hover, or a press shows its tooltip.
                    <Button
                      key={server.id}
                      variant="ghost"
                      size="xs"
                      icon={<StateDot shape={dot.shape} />}
                      aria-label={`Language server ${summary}`}
                      tooltip={summary}
                      tooltipProps={{ onPress: true }}
                      data-lsp-state={dot.state}
                      className="min-w-0 shrink"
                      // A click keeps the editor's focus.
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      <Text variant="supporting" className="@max-md:hidden" data-lsp-name>
                        {server.state === 'failed'
                          ? `${server.name}: ${server.message ?? 'failed'}`
                          : server.state === 'starting'
                            ? `${server.name}…`
                            : server.unresponsive
                              ? `${server.name}: not responding`
                              : server.name}
                      </Text>
                    </Button>
                  );
                })}
                {status?.language && (
                  <Text variant="supporting" className="@max-md:hidden">
                    {status.language}
                  </Text>
                )}
                {status && (
                  <Text variant="supporting" className="@max-md:hidden">
                    {status.lineEnding.toUpperCase()}
                  </Text>
                )}
              </div>
            </div>
          )}
          {search && createPortal(<EditorSearch handle={search} />, search.dom)}
        </Tabs>
      </div>
      <Dialog
        // Modal, it would make the recent windows view inert.
        open={visible && closing !== null && !recentWindowsCovered}
        onClose={() => setClosing(null)}
        size="S"
        title={`Save changes to ${closing ? basename(closing) : ''}?`}
        footer={
          <>
            <Button onClick={() => setClosing(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                const path = closing!;
                setClosing(null);
                void editor?.revert(path).then(() => op({ kind: 'close', path }));
              }}
            >
              Don't save
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const path = closing!;
                setClosing(null);
                void editor?.save(false, path).then((saved) => {
                  if (saved) op({ kind: 'close', path });
                });
              }}
            >
              Save
            </Button>
          </>
        }
      >
        Your changes are lost if you don't save them.
      </Dialog>
    </>
  );
}
