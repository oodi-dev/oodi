import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CommandPalette as Palette,
  CommandPaletteFooter,
  CommandPaletteInput,
  useCommandPaletteContext,
} from '@astryxdesign/core/CommandPalette';
import { createStaticSource } from '@astryxdesign/core/Typeahead';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { keyText, viewBinds } from '../lib/viewKeys';
import { isPagePath } from '../lib/views';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { ClientConfig, Command, KeyView, Overlay } from '../state/types';
import { getPrefix, getVscodeKeys } from '../state/configDefaults';
import { KeyHint } from './KeyHint';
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
import { plainTextInput } from '../lib/touch';
import { isDesktopApp, openDesktopWindow, switchDesktopServer } from '../lib/desktopApp';

interface Props {
  overlay: Extract<Overlay, { mode: 'command' }>;
  sessionId: string;
  send: (message: ClientMessage) => void;
  config: ClientConfig | null;
}

const ACTION_ID_PREFIX = 'action:';

/** 480px, within the visual viewport less a gutter on each side. */
const PALETTE_HEIGHT = 'min(480px, calc(var(--btm-viewport-height, 100dvh) - 2rem))';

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

/**
 * Palette input that keeps the first result highlighted whenever the query or results change,
 * and cycles through the results with Ctrl-N/P.
 */
function TopHighlightedInput() {
  const palette = useCommandPaletteContext();
  // The palette clears its highlight on every keystroke, even if the results stay the same.
  const search = palette?.search;
  const resultsKey = palette?.selectableItems.map((item) => item.value).join('\n') ?? '';
  const count = palette?.selectableItems.length ?? 0;
  const setHighlightedIndex = palette?.setHighlightedIndex;
  useEffect(() => {
    setHighlightedIndex?.(count > 0 ? 0 : -1);
  }, [search, resultsKey, count, setHighlightedIndex]);
  return (
    <CommandPaletteInput
      ref={plainTextInput}
      onKeyDown={(event) => {
        if (!palette || !count || !event.ctrlKey || (event.key !== 'n' && event.key !== 'p')) return;
        event.preventDefault();
        const step = event.key === 'n' ? 1 : -1;
        setHighlightedIndex?.((Math.max(palette.highlightedIndex, step > 0 ? -1 : 0) + step + count) % count);
      }}
    />
  );
}

/** Names the query that found nothing. */
function NoCommandsFound() {
  const search = useCommandPaletteContext()?.search.trim();
  return search ? <>No commands match “{search}”.</> : <>No commands</>;
}

function CommandHints({ pressHint }: { pressHint: (keys: string) => void }) {
  const palette = useCommandPaletteContext();
  return (
    <>
      {!!palette?.selectableItems.length && (
        <>
          <KeyHint keys={['up', 'down']} label="navigate" onPress={pressHint} />
          <KeyHint keys={['ctrl+n', 'ctrl+p']} label="cycle" onPress={pressHint} />
          <KeyHint keys={['enter']} label="run" onPress={pressHint} />
        </>
      )}
      <KeyHint keys={['esc']} label="close" onPress={pressHint} />
    </>
  );
}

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
  const source = useMemo(() => {
    const base = createStaticSource(commands);
    return {
      ...base,
      // Smart case, unlike `createStaticSource`.
      search: (query: string) => {
        const q = query.trim();
        if (!q) return commands;
        const matches = smartCase(q);
        return commands.filter((command) => matches(command.label));
      },
    };
  }, [commands]);
  return (
    <Palette
      ref={dialogRef}
      isOpen
      label={overlay.title}
      // Fixed height keeps the input still while results change; it shrinks
      // to the visual viewport, centered in it, and the results scroll.
      maxHeight={PALETTE_HEIGHT}
      style={{ height: PALETTE_HEIGHT, insetBlock: '0 calc(100% - var(--btm-viewport-height, 100%))' }}
      searchSource={source}
      input={<TopHighlightedInput />}
      emptySearchText={<NoCommandsFound />}
      footer={
        <CommandPaletteFooter>
          <CommandHints pressHint={pressHint} />
        </CommandPaletteFooter>
      }
      onOpenChange={(open) => {
        if (!open && useStore.getState().overlay === overlay) setOverlay(null);
      }}
      onValueChange={(id) => {
        const command = commands.find((item) => item.id === id);
        if (!command) return;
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
        const run = () => send({ type: 'run_command', command: id, session_id: sessionId });
        if (command.confirm) {
          const label = capitalize(command.label);
          setOverlay({
            mode: 'confirm',
            title: `${label}?`,
            description: command.confirm,
            actionLabel: label,
            onConfirm: run,
          });
        } else {
          run();
          setOverlay(null);
        }
      }}
      renderItem={(item) => (
        <HStack gap={2} vAlign="center" className="w-full">
          <VStack gap={0.5} className="min-w-0 flex-1">
            <Text className="btm-mono">{item.label}</Text>
            {item.description && <Text color="secondary">{item.description}</Text>}
          </VStack>
          {!!item.editorKeys?.length && (
            <span className="flex-none">
              <EditorKeys keys={item.editorKeys} />
            </span>
          )}
        </HStack>
      )}
    />
  );
}
