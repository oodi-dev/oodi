import { useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { keyText, viewBinds } from '../lib/viewKeys';
import { isPagePath } from '../lib/views';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { ClientConfig, Command, KeyView, Overlay } from '../state/types';
import { getPrefix, getVscodeKeys } from '../state/configDefaults';
import { KeyHint } from '../ui/KeyHint';
import { Palette, type PaletteRow } from '../ui/Palette';
import { Text } from '../ui/Text';
import { actionLabel, capitalize } from '../lib/actionLabel';
import { actionAvailable } from '../lib/actionAvailable';
import { runAction } from '../hooks/useKeybindings';
import { EDITOR_COMMANDS } from '../lib/nativeEditor/registry';
import { cmKeyCap, editorKeys, type EditorKey } from '../lib/nativeEditor/keyHelp';
import { OPEN_SETTINGS, workbenchKeysFor } from '../lib/workbenchKeys';
import { EditorKeys } from './EditorKeys';
import { KEY_SECTIONS } from './KeysDialog';
import { usePressHint } from '../hooks/usePressHint';
import { smartCase } from '../lib/smartCase';
import { isDesktopApp, openDesktopWindow, switchDesktopServer } from '../lib/desktopApp';

interface Props {
  overlay: Extract<Overlay, { mode: 'command' }>;
  sessionId: string;
  send: (message: ClientMessage) => void;
  config: ClientConfig | null;
}

const ACTION_ID_PREFIX = 'action:';

// Desktop app only, where just macOS has a menu for them.
const SWITCH_SERVER: Command = {
  id: 'switch-server',
  label: 'desktop: switch server',
  description: "Return to the desktop app's server picker.",
  confirm: null,
};
const NEW_WINDOW: Command = {
  id: 'new-desktop-window',
  label: 'desktop: new window',
  description: 'Open another desktop app window, on its server picker.',
  confirm: null,
};

/** A palette entry, with the keys that run it without the prefix. */
type PaletteItem = Command & { editorKeys?: EditorKey[] };

/** An action's `[root-keys]`, as palette keys. */
function rootKeys(action: string, config: ClientConfig | null): EditorKey[] {
  return (config?.root_binds ?? []).filter((bind) => bind.action === action).map((bind) => ({ caps: [bind.key] }));
}

/** An action's root keys, then VS Code's if they're on, as palette keys. */
function chordKeys(action: string, config: ClientConfig | null): EditorKey[] {
  const root = rootKeys(action, config);
  if (!getVscodeKeys(config)) return root;
  return [...root, ...workbenchKeysFor(action).map((key) => ({ caps: [cmKeyCap(key)] }))];
}

/** Keybinding actions as palette entries, after the server's own commands, with the view's prefix keys. */
function actionCommands(commands: Command[], config: ClientConfig | null, view: KeyView): PaletteItem[] {
  const keys = new Map<string, string[]>();
  for (const bind of viewBinds(config, view)) keys.set(bind.action, [...(keys.get(bind.action) ?? []), bind.key]);
  const actions = new Set([
    ...KEY_SECTIONS.flatMap((section) => section.actions),
    ...(config?.binds ?? []).map((bind) => bind.action),
    ...keys.keys(),
  ]);
  const prefix = getPrefix(config);
  const vim = config?.vim_mode ? { binds: config.vim_binds } : null;
  return [...actions]
    .filter((action) => action !== 'command-palette' && !commands.some((command) => command.id === action))
    .filter((action) => actionAvailable(action, config))
    .map((action) => {
      const bound = keys.get(action);
      return {
        id: `${ACTION_ID_PREFIX}${action}`,
        label: actionLabel(action, config?.popups),
        description: bound ? `${prefix}, then ${bound.map(keyText).join(' or ')}` : '',
        confirm: null,
        editorKeys: EDITOR_COMMANDS.includes(action)
          ? [...rootKeys(action, config), ...editorKeys(action, vim)]
          : chordKeys(action, config),
      };
    });
}

const commandRow = (item: PaletteItem): PaletteRow => ({
  title: <Text mono>{item.label}</Text>,
  description: item.description || undefined,
  meta: item.editorKeys?.length ? <EditorKeys keys={item.editorKeys} /> : undefined,
});

export function CommandPalette({ overlay, sessionId, send, config }: Props) {
  const setOverlay = useStore((state) => state.setOverlay);
  const navigate = useNavigate();
  const view: KeyView = isPagePath(useLocation().pathname) ? 'pages' : 'windows';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressHint = usePressHint(dialogRef);
  const commands = useMemo<PaletteItem[]>(
    () => [
      ...overlay.commands.map((command) =>
        command.id === 'open-config' ? { ...command, editorKeys: chordKeys(OPEN_SETTINGS, config) } : command,
      ),
      ...(isDesktopApp() ? [SWITCH_SERVER, NEW_WINDOW] : []),
      ...actionCommands(overlay.commands, config, view),
    ],
    [overlay, config, view],
  );
  const [query, setQuery] = useState('');
  const search = query.trim();
  const found = useMemo(() => {
    const matches = smartCase(search);
    return search ? commands.filter((command) => matches(command.label)) : commands;
  }, [commands, search]);
  const close = () => {
    // Not what the command opened in its place.
    if (useStore.getState().overlay === overlay) setOverlay(null);
  };

  const run = (command: PaletteItem) => {
    const { id } = command;
    const state = useStore.getState();
    if (id.startsWith(ACTION_ID_PREFIX)) {
      // Close first: actions may open their own overlay.
      setOverlay(null);
      runAction(id.slice(ACTION_ID_PREFIX.length), sessionId, send, (name) =>
        navigate(`/s/${encodeURIComponent(name)}`),
      );
      return;
    }
    if (id === 'open-config') {
      setOverlay(null);
      state.setSettingsOpen(true);
      return;
    }
    if (id === SWITCH_SERVER.id) {
      setOverlay(null);
      switchDesktopServer();
      return;
    }
    if (id === NEW_WINDOW.id) {
      setOverlay(null);
      openDesktopWindow();
      return;
    }
    if (id === 'about') {
      setOverlay({ mode: 'info', title: 'About oodi' });
      return;
    }
    if (id === 'system-info') {
      setOverlay({ mode: 'info', title: 'About oodi', tab: 'system' });
      return;
    }
    if (id === 'health') {
      setOverlay({ mode: 'info', title: 'About oodi', tab: 'health' });
      return;
    }
    if (id === 'toggle-latex') {
      const pane = state.getActivePaneId(sessionId);
      if (pane) state.toggleLatex(pane);
      setOverlay(null);
      return;
    }
    const start = () => send({ type: 'run_command', command: id, session_id: sessionId });
    if (command.confirm) {
      const label = capitalize(command.label);
      setOverlay({
        mode: 'confirm',
        title: `${label}?`,
        description: command.confirm,
        actionLabel: label,
        onConfirm: start,
      });
    } else {
      start();
      setOverlay(null);
    }
  };

  return (
    <Palette
      ref={dialogRef}
      label={overlay.title}
      fieldLabel="Search commands"
      listLabel="Commands"
      placeholder="Search…"
      query={query}
      onQuery={setQuery}
      items={found}
      row={commandRow}
      empty={search ? <>No commands match “{search}”.</> : <>No commands</>}
      onPick={(command) => {
        run(command);
        close();
      }}
      onClose={close}
      footer={
        <div className="flex flex-wrap items-center gap-x-4.5 gap-y-1 pointer-coarse:gap-y-0">
          {found.length > 0 && (
            <>
              <KeyHint keys={['up', 'down']} label="navigate" onPress={pressHint} />
              <KeyHint keys={['ctrl+n', 'ctrl+p']} label="cycle" onPress={pressHint} />
              <KeyHint keys={['enter']} label="run" onPress={pressHint} />
            </>
          )}
          <KeyHint className="ms-auto" keys={['esc']} label="close" onPress={pressHint} />
        </div>
      }
    />
  );
}
