import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { flushSync } from 'react-dom';
import type { ClientMessage } from '../protocol/messages';
import type { ClientConfig, ColorMode } from '../state/types';
import { colorSchemeLabel, DEFAULT_COLOR_SCHEMES } from '../lib/colorSchemeLabel';
import { APPEARANCES } from '../lib/appearance';
import { resolveDisplay, splitDisplayUpdate } from '../state/displayPreferences';
import { systemColorMode } from '../state/startupTheme';
import { PANE_BORDER_STYLES } from '../lib/paneSwitchBorder';
import { CHAT_AGENTS } from '../lib/agents';
import type { ShaderLayer } from '../generated/protocol';
import { hasShaderWallpaper } from '../lib/wallpaperCatalog';
import { useConfigPreview } from '../hooks/useConfigPreview';
import { ShaderLayerStack } from './ShaderLayerStack';
import { useWallpaperCheck, type WallpaperStatus } from '../hooks/useWallpaperCheck';
import {
  getDesktopBackgroundOpacity,
  getFontWeightRange,
  getBackdropBlur,
  getBackdropDim,
  getPopupBlur,
  getPopupOpacity,
  getToolbarBlur,
  getToolbarOpacity,
  getToolbarSaturate,
  getPaneSwitchBorderSpeed,
  getShowPaneTitles,
  getVscodeKeys,
  getTerminalFontFamily,
  getTerminalFontSize,
  getTerminalFontWeight,
  getWallpaperBlur,
  getWallpaperFollowsKeyboard,
  getWallpaperFollowsMouse,
  getWallpaperFps,
  getWallpaperOpacity,
  getWallpaperResolution,
  getWallpaperSaturate,
  getWallpaperSpeed,
} from '../state/configDefaults';
import { useStore } from '../state/store';
import { actionAvailable } from '../lib/actionAvailable';
import { ConnectSettings, ConnectSetup } from './ConnectSettings';
import { AccountSettings, MembersSettings, useAccountForm } from './TeamSettings';
import { useTeamMe } from '../hooks/useTeamMe';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Slider } from '@astryxdesign/core/Slider';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { SideNavItem } from '@astryxdesign/core/SideNav';
import { cycleTabs, enterTabPanel, firstControl, TABLIST } from '../lib/tabKeys';
import { layerTakesEscape } from '../lib/layerEscape';
import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { useClipboard, useListFocus, useMediaQuery } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import {
  Layout,
  LayoutContent,
  LayoutFooter,
  LayoutHeader,
  LayoutPanel,
  HStack,
  VStack,
} from '@astryxdesign/core/Layout';
import { KeyCap } from './KeyHint';
import { dialogSize, useAlertWidth } from '../lib/dialogSize';
import { NARROW_QUERY, SHORT_QUERY, TOUCH_QUERY, plainTextInput } from '../lib/touch';
import { actionLabel } from '../lib/actionLabel';
import { keyRows, recordedKey, takenNote } from '../lib/keyEditor';
import { keyText } from '../lib/viewKeys';
import { prefixError } from '../lib/prefixKey';
import { IS_MAC } from '../lib/nvimKeys';

interface Props {
  config: ClientConfig;
  send: (message: ClientMessage) => void;
  /** Resolves with the command's error, or null. */
  request: (message: ClientMessage) => Promise<string | null>;
}

/** Actions that leave Settings can reuse the prompt or warn in their own confirmation. */
export interface SettingsExit {
  requestClose: (proceed: () => void, label: string) => void;
  warning: string;
}

type Draft = {
  prefix: string;
  shell: string;
  appearance: ClientConfig['appearance'];
  colorsDark: string;
  colorsLight: string;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  animations: boolean;
  vscodeKeys: boolean;
  showPaneTitles: boolean;
  sessionSort: ClientConfig['session_sort'];
  windowSort: ClientConfig['window_sort'];
  startView: ClientConfig['start_view'];
  editor: ClientConfig['editor'];
  vimMode: boolean;
  chatAgent: ClientConfig['chat_default_agent'];
  chatPermissions: ClientConfig['chat_permissions'];
  chatSuggestions: boolean;
  virtualText: boolean;
  softWrap: boolean;
  windowGridCount: number;
  keyOverrides: Record<string, string>;
  pageKeyOverrides: Record<string, string>;
  cursorBlink: boolean;
  scrollback: number;
  allowTransparency: boolean;
  disableStdin: boolean;
  macosEditKeys: boolean;
  smoothScrollDuration: number;
  cursorAnimationDuration: number;
  cellBackgroundOpacity: number;
  consoleLevel: string;
  fileLevel: string;
  osNotifications: boolean;
  osNotificationLevel: ClientConfig['notifications']['os-level'];
  wallpaper: string;
  wallpaperShaders: ShaderLayer[];
  wallpaperOpacity: number;
  desktopBackgroundOpacity: number;
  wallpaperBlur: number;
  wallpaperSaturate: number;
  wallpaperSpeed: number;
  wallpaperFps: number;
  wallpaperResolution: number;
  wallpaperFollowsMouse: boolean;
  wallpaperFollowsKeyboard: boolean;
  backdropBlur: number;
  backdropDim: number;
  popupOpacity: number;
  popupBlur: number;
  toolbarOpacity: number;
  toolbarBlur: number;
  toolbarSaturate: number;
  paneSwitchBorderStyle: string;
  paneSwitchBorderSpeed: number;
};

type DraftKey = keyof Draft;

const DISPLAY_KEYS = new Set<DraftKey>([
  'appearance',
  'animations',
  'colorsDark',
  'colorsLight',
  'fontFamily',
  'fontWeight',
  'fontSize',
]);
const displayEntry = (entry: Entry) => entry.id === 'fontChoice' || DISPLAY_KEYS.has(entry.id as DraftKey);
const browserEntry = (entry: Entry) => entry.id === 'osPermission' || displayEntry(entry);

// Shell choices that aren't commands.
const SHELL_DEFAULT = ':default';
const SHELL_CUSTOM = ':custom';
const FONT_CUSTOM = ':custom';
// Typed font names preview after a pause: each change rebuilds terminals.
const FONT_PREVIEW_DEBOUNCE_MS = 500;
type ConfigUpdate = Extract<ClientMessage, { type: 'update_config' }>['update'];

function initialDraft(config: ClientConfig): Draft {
  return {
    prefix: config.prefix,
    shell: config.shell ?? '',
    appearance: config.appearance,
    colorsDark: config.team_url ? config.dark_source : (config.colors_dark ?? ''),
    colorsLight: config.team_url ? config.light_source : (config.colors_light ?? ''),
    fontFamily: getTerminalFontFamily(config),
    fontWeight: getTerminalFontWeight(config),
    fontSize: getTerminalFontSize(config),
    animations: config.animations,
    vscodeKeys: getVscodeKeys(config),
    showPaneTitles: getShowPaneTitles(config),
    sessionSort: config.session_sort,
    windowSort: config.window_sort,
    startView: config.start_view,
    editor: config.editor,
    vimMode: config.vim_mode,
    chatAgent: config.chat_default_agent,
    chatPermissions: config.chat_permissions,
    chatSuggestions: config.chat_prompt_suggestions,
    virtualText: config.virtual_text,
    softWrap: config.soft_wrap,
    windowGridCount: config.window_grid_count,
    // Only edited actions go to the server. The editor overlays them on the live bindings.
    keyOverrides: {},
    pageKeyOverrides: {},
    cursorBlink: config.terminal.cursorBlink ?? true,
    scrollback: config.terminal.scrollback ?? 100_000,
    allowTransparency:
      config.terminal.allowTransparency ?? (config.wallpaper != null || hasShaderWallpaper(config.wallpaper_shaders)),
    disableStdin: config.terminal.disableStdin ?? false,
    macosEditKeys: config.terminal.macosEditKeys ?? true,
    smoothScrollDuration: config.terminal.smoothScrollDuration ?? 120,
    cursorAnimationDuration: config.terminal.cursorAnimationDuration ?? 120,
    cellBackgroundOpacity: config.terminal.cellBackgroundOpacity ?? 1,
    consoleLevel: config.log['console-level'],
    fileLevel: config.log['file-level'],
    osNotifications: config.notifications.os,
    osNotificationLevel: config.notifications['os-level'],
    wallpaper: config.wallpaper ?? '',
    wallpaperShaders: config.wallpaper_shaders,
    wallpaperOpacity: getWallpaperOpacity(config),
    desktopBackgroundOpacity: getDesktopBackgroundOpacity(config),
    wallpaperBlur: getWallpaperBlur(config),
    wallpaperSaturate: getWallpaperSaturate(config),
    wallpaperSpeed: getWallpaperSpeed(config),
    wallpaperFps: getWallpaperFps(config),
    wallpaperResolution: getWallpaperResolution(config),
    wallpaperFollowsMouse: getWallpaperFollowsMouse(config),
    wallpaperFollowsKeyboard: getWallpaperFollowsKeyboard(config),
    backdropBlur: getBackdropBlur(config),
    backdropDim: getBackdropDim(config),
    popupOpacity: getPopupOpacity(config),
    popupBlur: getPopupBlur(config),
    toolbarOpacity: getToolbarOpacity(config),
    toolbarBlur: getToolbarBlur(config),
    toolbarSaturate: getToolbarSaturate(config),
    paneSwitchBorderStyle: config.pane_switch_border ?? 'none',
    paneSwitchBorderSpeed: getPaneSwitchBorderSpeed(config),
  };
}

/** Fixed-width slider value, so every track in the form has the same length. */
function formatSliderValue(value: number, step: number): string {
  const decimals = Math.min(2, step < 1 ? (String(step).split('.')[1]?.length ?? 0) : 0);
  // Figure spaces are digit-wide and don't collapse.
  return value.toFixed(decimals).padStart(5, '\u2007');
}

function toConfigUpdate(draft: Partial<Draft>, dirty: Set<DraftKey>): ConfigUpdate {
  const update: ConfigUpdate = {};
  if (dirty.has('prefix')) update.prefix = draft.prefix;
  if (dirty.has('shell')) update.shell = draft.shell;
  if (dirty.has('showPaneTitles')) update.show_pane_titles = draft.showPaneTitles;
  if (dirty.has('sessionSort')) update.session_sort = draft.sessionSort;
  if (dirty.has('windowSort')) update.window_sort = draft.windowSort;
  if (dirty.has('startView')) update.start_view = draft.startView;
  if (dirty.has('editor')) update.editor = draft.editor;
  if (dirty.has('vimMode')) update.vim_mode = draft.vimMode;
  if (dirty.has('chatAgent')) update.chat_default_agent = draft.chatAgent;
  if (dirty.has('chatPermissions')) update.chat_permissions = draft.chatPermissions;
  if (dirty.has('chatSuggestions')) update.chat_prompt_suggestions = draft.chatSuggestions;
  if (dirty.has('virtualText')) update.virtual_text = draft.virtualText;
  if (dirty.has('softWrap')) update.soft_wrap = draft.softWrap;
  if (dirty.has('windowGridCount')) update.window_grid_count = draft.windowGridCount;
  if (dirty.has('keyOverrides')) update.keys = draft.keyOverrides;
  if (dirty.has('pageKeyOverrides')) update.page_keys = draft.pageKeyOverrides;
  if (dirty.has('appearance')) update.appearance = draft.appearance;
  if (dirty.has('colorsDark')) update.colors_dark = draft.colorsDark;
  if (dirty.has('colorsLight')) update.colors_light = draft.colorsLight;
  if (dirty.has('fontFamily')) update.font_family = draft.fontFamily?.trim();
  if (dirty.has('fontWeight')) update.font_weight = draft.fontWeight;
  if (dirty.has('fontSize')) update.font_size = draft.fontSize;
  if (dirty.has('cursorBlink')) update.cursor_blink = draft.cursorBlink;
  if (dirty.has('scrollback')) update.scrollback = draft.scrollback;
  if (dirty.has('allowTransparency')) update.allow_transparency = draft.allowTransparency;
  if (dirty.has('disableStdin')) update.disable_stdin = draft.disableStdin;
  if (dirty.has('macosEditKeys')) update.macos_edit_keys = draft.macosEditKeys;
  if (dirty.has('smoothScrollDuration')) update.smooth_scroll_duration = draft.smoothScrollDuration;
  if (dirty.has('cursorAnimationDuration')) update.cursor_animation_duration = draft.cursorAnimationDuration;
  if (dirty.has('cellBackgroundOpacity')) update.cell_background_opacity = draft.cellBackgroundOpacity;
  if (dirty.has('animations')) update.animations = draft.animations;
  if (dirty.has('vscodeKeys')) update.vscode_keys = draft.vscodeKeys;
  if (dirty.has('consoleLevel')) update.console_level = draft.consoleLevel;
  if (dirty.has('fileLevel')) update.file_level = draft.fileLevel;
  if (dirty.has('osNotifications')) update.os_notifications = draft.osNotifications;
  if (dirty.has('osNotificationLevel')) update.os_notification_level = draft.osNotificationLevel;
  if (dirty.has('wallpaper')) update.wallpaper = draft.wallpaper;
  if (dirty.has('wallpaperShaders')) update.wallpaper_shaders = draft.wallpaperShaders;
  if (dirty.has('wallpaperOpacity')) update.wallpaper_opacity = draft.wallpaperOpacity;
  if (dirty.has('desktopBackgroundOpacity')) update.desktop_background_opacity = draft.desktopBackgroundOpacity;
  if (dirty.has('wallpaperBlur')) update.wallpaper_blur = draft.wallpaperBlur;
  if (dirty.has('wallpaperSaturate')) update.wallpaper_saturate = draft.wallpaperSaturate;
  if (dirty.has('wallpaperSpeed')) update.wallpaper_speed = draft.wallpaperSpeed;
  if (dirty.has('wallpaperFps')) update.wallpaper_fps = draft.wallpaperFps;
  if (dirty.has('wallpaperResolution')) update.wallpaper_resolution = draft.wallpaperResolution;
  if (dirty.has('wallpaperFollowsMouse')) {
    update.wallpaper_shader_follows_mouse_cursor = draft.wallpaperFollowsMouse;
  }
  if (dirty.has('wallpaperFollowsKeyboard')) {
    update.wallpaper_shader_follows_keyboard_input = draft.wallpaperFollowsKeyboard;
  }
  if (dirty.has('backdropBlur')) update.backdrop_blur = draft.backdropBlur;
  if (dirty.has('backdropDim')) update.backdrop_dim = draft.backdropDim;
  if (dirty.has('popupOpacity')) update.popup_opacity = draft.popupOpacity;
  if (dirty.has('popupBlur')) update.popup_blur = draft.popupBlur;
  if (dirty.has('toolbarOpacity')) update.toolbar_opacity = draft.toolbarOpacity;
  if (dirty.has('toolbarBlur')) update.toolbar_blur = draft.toolbarBlur;
  if (dirty.has('toolbarSaturate')) update.toolbar_saturate = draft.toolbarSaturate;
  if (dirty.has('paneSwitchBorderStyle')) update.pane_switch_border = draft.paneSwitchBorderStyle;
  if (dirty.has('paneSwitchBorderSpeed')) update.pane_switch_border_speed = draft.paneSwitchBorderSpeed;
  return update;
}

const FILE_FORMAT_NAMES = { toml: 'TOML', nix: 'Nix' };
type FileFormat = keyof typeof FILE_FORMAT_NAMES;
const FILE_FORMAT_KEY = 'oodi-settings-format';

function storedFileFormat(): FileFormat {
  try {
    return localStorage.getItem(FILE_FORMAT_KEY) === 'nix' ? 'nix' : 'toml';
  } catch {
    return 'toml';
  }
}

const COLORS_KEY = { dark: 'colorsDark', light: 'colorsLight' } as const satisfies Record<ColorMode, DraftKey>;

function previewTheme(config: ClientConfig, draft: Draft, dirty: Set<DraftKey>) {
  const mode = draft.appearance === 'auto' ? systemColorMode() : draft.appearance;
  const resolved = mode === 'dark' ? config.dark_theme : config.light_theme;
  const key = COLORS_KEY[mode];
  if (!dirty.has(key)) return resolved;
  return config.color_scheme_themes[draft[key] || DEFAULT_COLOR_SCHEMES[mode]] ?? resolved;
}

const TAB_LABELS = {
  general: 'General',
  notifications: 'Notifications',
  keybinds: 'Key binds',
  logging: 'Logging',
  wallpaper: 'Wallpaper',
  terminal: 'Terminal',
  effects: 'Effects',
  connect: 'Connect',
  account: 'Account',
  members: 'Members',
};
type SettingsTab = keyof typeof TAB_LABELS;
const SETTINGS_TABS = Object.keys(TAB_LABELS) as SettingsTab[];
/** The settings tabs plus the generated config file, which search skips. */
type SettingsView = SettingsTab | 'file';
const VIEWS: SettingsView[] = [...SETTINGS_TABS, 'file'];
const isConfigView = (view: SettingsView) => view !== 'account' && view !== 'members' && view !== 'connect';
const VIEW_LABELS: Record<SettingsView, string> = { ...TAB_LABELS, file: 'Config file' };
const FILE_TERMS = 'config file config.toml home manager nix reset temporary shared settings overrides';
/** Too narrow or short for the section list beside a section. */
const COMPACT_QUERY = `${NARROW_QUERY}, ${SHORT_QUERY}`;
/** Room for every section at 32px a row, team ones included. */
const ROOMY_QUERY = '(min-height: 640px)';

/**
 * One setting: a stable id (its React key, so edits never remount it), the
 * words the search matches (with its tab's label and its config option
 * name), and its control. Runs of `form` entries share a FormLayout, `list`
 * ones a list.
 */
type Entry = { id: string; terms: string; node: ReactNode; kind: 'form' | 'list' | 'plain'; group?: string };
const formEntry = (id: string, terms: string, node: ReactNode): Entry => ({ id, terms, node, kind: 'form' });
const listEntry = (id: string, terms: string, node: ReactNode): Entry => ({ id, terms, node, kind: 'list' });
const plainEntry = (id: string, terms: string, node: ReactNode): Entry => ({ id, terms, node, kind: 'plain' });
const isEntry = (entry: Entry | false): entry is Entry => entry !== false;
const withTerms = (entry: Entry, terms: string): Entry => ({ ...entry, terms: `${entry.terms} ${terms}` });
const LOG_LEVEL_TIP =
  'Log levels include off, error, warn, info, debug, and trace. Tracing directives such as oodi=debug,tower_http=info also work. Changes apply after restart.';
const TOOLBAR_TERMS = 'side bar sidebar location bar status bar glass transparency';
const WINDOW_GRID_TIP = 'How many live thumbnails of recently viewed windows Recent windows (prefix + w) shows.';

/** Config file names of the draft's fields, so a key pasted from config.toml or the docs finds its setting. */
const OPTION_NAMES: Record<DraftKey, string> = {
  prefix: 'prefix',
  shell: 'shell',
  appearance: 'appearance',
  colorsDark: 'colors-dark theme-dark',
  colorsLight: 'colors-light theme-light',
  fontFamily: 'font-family',
  fontWeight: 'font-weight',
  fontSize: 'font-size',
  animations: 'animations',
  vscodeKeys: 'vscode-keys',
  showPaneTitles: 'show-pane-titles',
  sessionSort: 'session-sort',
  windowSort: 'window-sort',
  startView: 'start-view',
  editor: 'editor',
  vimMode: 'vim native-editor',
  chatAgent: 'default-agent chat',
  chatPermissions: 'permissions chat',
  chatSuggestions: 'prompt-suggestions chat ghost',
  virtualText: 'virtual-text native-editor diagnostics',
  softWrap: 'soft-wrap native-editor wrap lines',
  windowGridCount: 'window-grid-count',
  keyOverrides: 'keys',
  pageKeyOverrides: 'page-keys',
  cursorBlink: 'cursor-blink',
  scrollback: 'scrollback',
  allowTransparency: 'allow-transparency',
  disableStdin: 'disable-stdin',
  macosEditKeys: 'macos-edit-keys',
  smoothScrollDuration: 'smooth-scroll-duration',
  cursorAnimationDuration: 'cursor-animation-duration',
  cellBackgroundOpacity: 'cell-background-opacity',
  consoleLevel: 'console-level',
  fileLevel: 'file-level',
  osNotifications: 'os notifications',
  osNotificationLevel: 'os-level',
  wallpaper: 'wallpaper',
  wallpaperShaders: 'wallpaper-shader',
  wallpaperOpacity: 'wallpaper-opacity',
  desktopBackgroundOpacity: 'desktop-background-opacity',
  wallpaperBlur: 'wallpaper-blur',
  wallpaperSaturate: 'wallpaper-saturate',
  wallpaperSpeed: 'wallpaper-speed',
  wallpaperFps: 'wallpaper-fps',
  wallpaperResolution: 'wallpaper-resolution',
  wallpaperFollowsMouse: 'wallpaper-shader-follows-mouse-cursor',
  wallpaperFollowsKeyboard: 'wallpaper-shader-follows-keyboard-input',
  backdropBlur: 'backdrop-blur',
  backdropDim: 'backdrop-dim',
  popupOpacity: 'popup-opacity',
  popupBlur: 'popup-blur',
  toolbarOpacity: 'toolbar-opacity',
  toolbarBlur: 'toolbar-blur',
  toolbarSaturate: 'toolbar-saturate',
  paneSwitchBorderStyle: 'pane-switch-border',
  paneSwitchBorderSpeed: 'pane-switch-border-speed',
};

/** Whether every word of the query is in the entry's tab label, terms, or config option name. */
function matchesQuery(tabLabel: string, entry: Entry, words: string[]): boolean {
  const option = (OPTION_NAMES as Record<string, string | undefined>)[entry.id] ?? '';
  const terms = `${tabLabel} ${entry.terms} ${option}`.toLowerCase();
  return words.every((word) => terms.includes(word));
}

function renderEntries(entries: Entry[]): ReactNode[] {
  const runs: Entry[][] = [];
  for (const entry of entries) {
    const last = runs[runs.length - 1];
    if (last && last[0].kind === entry.kind && entry.kind !== 'plain' && last[0].group === entry.group)
      last.push(entry);
    else runs.push([entry]);
  }
  return runs.map((run, index) => {
    const key = `${run[0].kind}-${index}`;
    const nodes = run.map((entry) => <Fragment key={entry.id}>{entry.node}</Fragment>);
    if (run[0].kind === 'form') return <FormLayout key={key}>{nodes}</FormLayout>;
    const group = run[0].group;
    if (run[0].kind === 'list' && group)
      return (
        <VStack key={key} gap={1} role="group" aria-labelledby={`${key}-heading`} data-key-group={group}>
          <Heading level={5} id={`${key}-heading`}>
            {group}
          </Heading>
          {nodes}
        </VStack>
      );
    if (run[0].kind === 'list')
      return (
        <VStack key={key} gap={1}>
          {nodes}
        </VStack>
      );
    return <Fragment key={key}>{nodes}</Fragment>;
  });
}

/**
 * The first Escape during a search clears it, wherever focus is in the
 * dialog. Open layers and key recording get Escape first.
 */
function escapeClearsSearch(e: ReactKeyboardEvent<HTMLElement>, searching: boolean): boolean {
  if (e.key !== 'Escape' || !searching || e.defaultPrevented || layerTakesEscape(e)) return false;
  const target = e.target as Element;
  if (target.closest('[role="listbox"], [role="menu"]')) return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}

/**
 * A character typed outside a text field (on a section, a switch, the dialog)
 * goes to the search field, which takes focus before the key types into it.
 */
function typeToSearch(e: ReactKeyboardEvent<HTMLElement>, show: () => HTMLInputElement | null): boolean {
  if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return false;
  const target = e.target as HTMLElement;
  if (!e.currentTarget.contains(target)) return false;
  if (target.matches('input, textarea, select, [contenteditable]')) return false;
  // Listbox and menu typeahead.
  if (target.closest('[role="listbox"], [role="menu"], [role="option"], [role="menuitem"]')) return false;
  const search = show();
  search?.focus();
  return !!search;
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

/** The key editor's groups, as the key binding docs split them. */
const KEY_GROUPS = {
  windows: { label: 'Windows', terms: 'windows keys' },
  pages: { label: 'Pages', terms: 'pages page-keys' },
  shared: { label: 'Shared', terms: 'shared windows pages keys' },
} as const;

/**
 * A binding shown as its key cap; click it, then press the new key. Escape
 * cancels. Touch screens type the key into an input, which opens the keyboard.
 */
function KeyBindField({
  label,
  value,
  note,
  onChange,
}: {
  label: string;
  value: string;
  /** Why the key doesn't run it somewhere: another action took it. */
  note?: string;
  onChange: (key: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const touch = useMediaQuery(TOUCH_QUERY);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!recording) return;
    // Window capture runs before the keybinding hook and the dialog's Escape handling.
    const onKeyDown = (e: KeyboardEvent) => {
      // Android keyboards send Unidentified; the touch input reads their text.
      if (MODIFIER_KEYS.has(e.key) || e.key === 'Unidentified' || e.isComposing) return;
      // Cmd chords stay the browser's, and recording goes on.
      const key = recordedKey(e);
      if (key === null) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key !== 'Escape') onChange(key);
      setRecording(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, onChange]);

  if (touch && recording)
    return (
      <TextInput
        ref={(input) => {
          inputRef.current = input;
          plainTextInput(input);
        }}
        label={`Type a key for ${label}`}
        isLabelHidden
        size="sm"
        value=""
        placeholder={`${label}: type a key…`}
        autoComplete="off"
        onChange={(typed) => {
          const key = [...typed].pop();
          if (key) onChange(key);
          setRecording(false);
        }}
        onBlur={() => setRecording(false)}
      />
    );

  return (
    <Button
      label={recording ? `Press a key for ${label}` : `Change key for ${label}`}
      size="sm"
      variant="ghost"
      width="100%"
      onClick={() => {
        if (!touch) return setRecording((current) => !current);
        // iOS opens the keyboard only for focus taken during the tap.
        flushSync(() => setRecording(true));
        inputRef.current?.focus();
      }}
      onBlur={() => setRecording(false)}
      className="[&>span>span]:flex-1"
    >
      <HStack as="span" gap={3} vAlign="center" hAlign="between" className="w-full">
        <VStack as="span" gap={0} className="items-start text-left">
          <Text>{label}</Text>
          {note && !recording && (
            <Text size="sm" color="secondary" data-key-taken>
              {note}
            </Text>
          )}
        </VStack>
        {recording ? (
          <Text color="accent">Press a key…</Text>
        ) : value ? (
          <KeyCap keys={value} />
        ) : (
          <Text color="secondary">Unbound</Text>
        )}
      </HStack>
    </Button>
  );
}

function NotificationStatus({ enabled }: { enabled: boolean }) {
  const permission = () => (typeof Notification === 'undefined' ? ('unsupported' as const) : Notification.permission);
  const [status, setStatus] = useState(permission);
  useEffect(() => {
    const refresh = () => setStatus(permission());
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const preference = enabled ? '' : ' The server preference is off.';
  if (status === 'denied')
    return (
      <Banner
        status="warning"
        title="OS notifications are off in this browser"
        description={`This site is blocked. Allow notifications in your browser’s site settings.${preference}`}
      />
    );
  if (status === 'unsupported')
    return <Text color="secondary">OS notifications are off. This browser does not support them.{preference}</Text>;
  if (status === 'default')
    return (
      <HStack gap={2} vAlign="center">
        <Text color="secondary">OS notifications are off. This browser needs permission.{preference}</Text>
        <Button label="Allow" onClick={() => void Notification.requestPermission().then(setStatus)} />
      </HStack>
    );
  return (
    <Text color="secondary">
      {enabled
        ? 'OS notifications are on in this browser when oodi is in the background.'
        : 'This browser allows notifications. The server preference is off.'}
    </Text>
  );
}

export function ConfigPage({ config, send, request }: Props) {
  const compact = useMediaQuery(COMPACT_QUERY);
  const short = useMediaQuery(SHORT_QUERY);
  const roomy = useMediaQuery(ROOMY_QUERY);
  const touch = useMediaQuery(TOUCH_QUERY);
  const [tab, setTab] = useState<SettingsView>(() => useStore.getState().settingsTab ?? 'general');
  // Compact layouts show the section list or one section.
  const [browsing, setBrowsing] = useState(() => !useStore.getState().settingsTab);
  const connect = useStore((state) => state.connect);
  // Team mode: Account for members, Members for admins.
  const me = useTeamMe();
  const account = useAccountForm();
  const alertWidth = useAlertWidth();
  const [confirm, setConfirm] = useState<{ discard: () => void; label: string } | 'reset' | null>(null);
  const setConfigPreview = useStore((state) => state.setConfigPreview);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const team = !!config.team_url;
  const serverConfig = useStore((state) => state.serverConfig);
  const preferences = useStore((state) => state.displayPreferences);
  const updateDisplay = useStore((state) => state.updateDisplay);
  // Live defaults and edits from other tabs fill every untouched field.
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const initial = useMemo(() => initialDraft(config), [config]);
  const requestedWeight = team ? (preferences.font_weight ?? getTerminalFontWeight(serverConfig)) : initial.fontWeight;
  const draft = useMemo(() => {
    const values = { ...initial, ...edits };
    if (edits.fontFamily !== undefined || edits.fontWeight !== undefined) {
      const { min, max } = getFontWeightRange(config.fonts, values.fontFamily);
      const weight = edits.fontWeight ?? requestedWeight;
      values.fontWeight = Math.min(max, Math.max(min, weight));
    }
    return values;
  }, [config, initial, edits, requestedWeight]);
  const dirty = useMemo(() => new Set(Object.keys(edits) as DraftKey[]), [edits]);
  const [customShell, setCustomShell] = useState(false);
  const [customFont, setCustomFont] = useState(false);
  const [typedFont, setTypedFont] = useState(draft.fontFamily);
  const wallpaperCheck = useWallpaperCheck(draft.wallpaper);
  const { copy, isCopied } = useClipboard({ announce: 'Copied' });
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const place = !compact ? 'wide' : searching ? 'search' : browsing ? 'list' : 'section';
  const showFile = tab === 'file' && !searching && place !== 'list';
  const inSection = place === 'section';
  const openSection = (view: SettingsView) => {
    setQuery('');
    setTab(view);
    setBrowsing(false);
  };
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const resultsRef = useRef<HTMLElement>(null);
  const [fileFormat, setFileFormat] = useState<FileFormat>(storedFileFormat);
  const { shared, personal } = useMemo(() => {
    const update = toConfigUpdate(edits, dirty);
    // Browser preferences retain the requested weight. Server writes use the preview.
    if (!team && (dirty.has('fontWeight') || draft.fontWeight !== initial.fontWeight)) {
      update.font_weight = draft.fontWeight;
    }
    return splitDisplayUpdate(update, team);
  }, [edits, dirty, team, draft.fontWeight, initial.fontWeight]);
  const hasPersonal = Object.keys(personal).length > 0;
  const hasShared = Object.keys(shared).length > 0;
  // What Save would write, so it keeps settings the dialog doesn't show.
  const configPreview = useConfigPreview(shared, showFile, serverConfig);
  const configText = configPreview.preview?.[fileFormat] ?? '';

  const knownFont = config.fonts.some((font) => font.family === draft.fontFamily);
  const fontChoice = customFont || !knownFont ? FONT_CUSTOM : draft.fontFamily;
  const fontInvalid =
    fontChoice === FONT_CUSTOM && draft.fontFamily.trim() === '' ? 'Enter the name of an installed font.' : null;
  useEffect(() => {
    const timer = setTimeout(() => setTypedFont(draft.fontFamily.trim()), FONT_PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft.fontFamily]);
  const previewFont =
    fontChoice === FONT_CUSTOM && dirty.has('fontFamily')
      ? typedFont || getTerminalFontFamily(config)
      : draft.fontFamily;

  const previewConfig = useMemo<ClientConfig>(
    () => ({
      ...(team
        ? resolveDisplay(config, personal, systemColorMode())
        : { ...config, theme: previewTheme(config, draft, dirty) }),
      animations: draft.animations,
      vscode_keys: draft.vscodeKeys,
      show_pane_titles: draft.showPaneTitles,
      vim_mode: draft.vimMode,
      virtual_text: draft.virtualText,
      soft_wrap: draft.softWrap,
      terminal: {
        ...config.terminal,
        cursorBlink: draft.cursorBlink,
        scrollback: draft.scrollback,
        fontFamily: previewFont,
        fontSize: draft.fontSize,
        fontWeight: draft.fontWeight,
        // Keep null until the user changes this control so a wallpaper can
        // still enable terminal transparency through its normal default.
        allowTransparency: dirty.has('allowTransparency') ? draft.allowTransparency : config.terminal.allowTransparency,
        disableStdin: dirty.has('disableStdin') ? draft.disableStdin : config.terminal.disableStdin,
        macosEditKeys: dirty.has('macosEditKeys') ? draft.macosEditKeys : config.terminal.macosEditKeys,
        smoothScrollDuration: dirty.has('smoothScrollDuration')
          ? draft.smoothScrollDuration
          : config.terminal.smoothScrollDuration,
        cursorAnimationDuration: dirty.has('cursorAnimationDuration')
          ? draft.cursorAnimationDuration
          : config.terminal.cursorAnimationDuration,
        cellBackgroundOpacity: draft.cellBackgroundOpacity,
      },
      wallpaper: draft.wallpaper || null,
      // An edited wallpaper previews once checked, through the same proxy as applied ones.
      wallpaper_url: draft.wallpaper === (config.wallpaper ?? '') ? config.wallpaper_url : wallpaperCheck.url,
      wallpaper_shaders: draft.wallpaperShaders,
      wallpaper_opacity: draft.wallpaperOpacity,
      desktop_background_opacity: draft.desktopBackgroundOpacity,
      wallpaper_blur: draft.wallpaperBlur,
      wallpaper_saturate: draft.wallpaperSaturate,
      wallpaper_speed: draft.wallpaperSpeed,
      wallpaper_fps: draft.wallpaperFps,
      wallpaper_resolution: draft.wallpaperResolution,
      wallpaper_shader_follows_mouse_cursor: draft.wallpaperFollowsMouse,
      wallpaper_shader_follows_keyboard_input: draft.wallpaperFollowsKeyboard,
      backdrop_blur: draft.backdropBlur,
      backdrop_dim: draft.backdropDim,
      popup_opacity: draft.popupOpacity,
      popup_blur: draft.popupBlur,
      toolbar_opacity: draft.toolbarOpacity,
      toolbar_blur: draft.toolbarBlur,
      toolbar_saturate: draft.toolbarSaturate,
      pane_switch_border: draft.paneSwitchBorderStyle || null,
      pane_switch_border_speed: draft.paneSwitchBorderSpeed,
    }),
    [config, draft, dirty, wallpaperCheck.url, previewFont, team, personal],
  );

  // The active session consumes this local layer directly, so draft changes
  // update its real terminals without a control-socket round trip.
  useEffect(() => {
    setConfigPreview(previewConfig);
  }, [previewConfig, setConfigPreview]);
  useEffect(() => () => setConfigPreview(null), [setConfigPreview]);

  const update = <K extends DraftKey>(key: K, value: Draft[K]) => {
    setEdits((current) => {
      const next = { ...current };
      if (
        value === (key === 'fontWeight' ? requestedWeight : initial[key]) ||
        (key === 'wallpaperShaders' && JSON.stringify(value) === JSON.stringify(initial[key]))
      ) {
        delete next[key];
      } else next[key] = value;
      return next;
    });
  };

  const knownShell = draft.shell === '' || config.shells.some((shell) => shell.command === draft.shell);
  const shellChoice = customShell || !knownShell ? SHELL_CUSTOM : draft.shell || SHELL_DEFAULT;
  const chooseShell = (value: string) => {
    setCustomShell(value === SHELL_CUSTOM);
    if (value !== SHELL_CUSTOM) update('shell', value === SHELL_DEFAULT ? '' : value);
  };

  const chooseFont = (value: string) => {
    setCustomFont(value === FONT_CUSTOM);
    if (value !== FONT_CUSTOM) update('fontFamily', value);
  };

  const prefixInvalid = dirty.has('prefix') && draft.prefix.trim() !== '' ? prefixError(draft.prefix) : null;

  const [submitting, setSubmitting] = useState<'apply' | 'save' | 'reset' | null>(null);
  const saving = submitting !== null || account.busy === 'save';
  const invalid = !!prefixInvalid || !!fontInvalid;
  const showSave = hasShared || (!hasPersonal && config.has_overrides);
  const applyLabel = !team
    ? 'Apply'
    : !hasPersonal
      ? 'Apply to team'
      : hasShared
        ? 'Apply to browser and team'
        : 'Apply to browser';

  // Commit browser choices only after the server accepts the shared part.
  const submit = async (action: 'apply' | 'save') => {
    if (saving || invalid || (action === 'save' ? !showSave : !dirty.size)) return;
    if (action === 'save' || hasShared) {
      setSubmitting(action);
      const error = await request({ type: action === 'save' ? 'save_config' : 'update_config', update: shared });
      setSubmitting(null);
      if (error) {
        if (action === 'save') openSection('file');
        return;
      }
      if (action === 'apply')
        useStore
          .getState()
          .showToast(
            team ? 'Shared settings applied until restart or config reload' : 'Applied until restart or config reload',
          );
    }
    if (hasPersonal) updateDisplay(personal, send);
    if (account.changed) {
      setEdits({});
      setCustomShell(false);
      setCustomFont(false);
      openSection('account');
    } else setSettingsOpen(false);
  };

  const resetBrowser = () => {
    setEdits((current) => {
      const next = { ...current };
      for (const key of DISPLAY_KEYS) delete next[key];
      return next;
    });
    setCustomFont(false);
    updateDisplay(null, send);
  };

  const resetLabel = team ? 'Reset shared settings' : 'Reset temporary settings';
  useEffect(() => {
    if (confirm === 'reset' && !config.has_overrides) setConfirm(null);
  }, [confirm, config.has_overrides]);
  const reset = async () => {
    if (saving || !config.has_overrides) return;
    setSubmitting('reset');
    const error = await request({ type: 'reset_config' });
    setSubmitting(null);
    setConfirm(null);
    if (!error) useStore.getState().showToast('Temporary settings cleared');
  };

  const { min: weightMin, max: weightMax } = getFontWeightRange(config.fonts, draft.fontFamily);

  // `[[popup]]` tables set popup keys, not `[keys]`.
  // Off surfaces' actions aren't offered (`actionAvailable`), as in the palette.
  const bindingRows = keyRows(config, {
    keys: { ...config.keys, ...draft.keyOverrides },
    pageKeys: { ...config.page_keys, ...draft.pageKeyOverrides },
  }).filter((row) => actionAvailable(row.action, config));

  const pendingCount = [...dirty].reduce(
    (count, field) =>
      count + (field === 'keyOverrides' || field === 'pageKeyOverrides' ? Object.keys(draft[field]).length : 1),
    0,
  );
  const pending = [
    pendingCount && `${pendingCount} pending ${pendingCount === 1 ? 'change' : 'changes'}`,
    account.changed && 'Unsaved profile',
  ]
    .filter(Boolean)
    .join(' · ');
  const hasPending = !!pending;
  const requestClose = useCallback(
    (proceed: () => void, label = 'Discard changes') => {
      if (saving || confirm) return;
      if (hasPending) setConfirm({ discard: proceed, label });
      else proceed();
    },
    [saving, confirm, hasPending],
  );
  useLayoutEffect(() => {
    useStore.setState({ requestSettingsClose: requestClose });
    return () => useStore.setState({ requestSettingsClose: null });
  }, [requestClose]);
  const goBack = () => requestClose(() => setSettingsOpen(false));
  const clearSearch = () => {
    setQuery('');
    // The focused result may unmount with the results.
    searchRef.current?.focus();
  };
  // Escape and the system's Back go up one level at a time.
  const dismiss = () => {
    if (searching) clearSearch();
    else if (inSection) setBrowsing(true);
    else goBack();
  };
  const answerClose = useEffectEvent(dismiss);
  // Chromium closes the dialog itself, past `preventDefault`, when Back repeats
  // without other input. Reopen it first, so a discard prompt goes on top.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const reopen = (e: Event) => {
      if (e.target !== dialog || e.cancelable) return;
      e.stopPropagation();
      const focused = document.activeElement as HTMLElement | null;
      const closed = () => {
        dialog.showModal();
        focused?.focus();
        answerClose();
      };
      dialog.addEventListener('close', closed, { once: true });
    };
    dialog.addEventListener('cancel', reopen, true);
    return () => dialog.removeEventListener('cancel', reopen, true);
  }, []);
  const exit: SettingsExit = {
    requestClose,
    warning: hasPending ? ' Pending changes in Settings will be lost.' : '',
  };

  const toggle = (
    key: { [K in DraftKey]: Draft[K] extends boolean ? K : never }[DraftKey],
    label: string,
    tip?: string,
  ): Entry =>
    formEntry(
      key,
      `${label} ${tip ?? ''}`,
      <Switch
        key={key}
        label={label}
        labelTooltip={tip}
        value={draft[key]}
        onChange={(value) => update(key, value)}
        labelPosition="start"
        labelSpacing="spread"
      />,
    );
  const text = (
    key: { [K in DraftKey]: Draft[K] extends string ? K : never }[DraftKey],
    label: string,
    tip?: string,
    /** An error message, or a full status. */
    status?: string | WallpaperStatus | null,
  ): Entry =>
    formEntry(
      key,
      `${label} ${tip ?? ''}`,
      <TextInput
        key={key}
        ref={plainTextInput}
        label={label}
        value={draft[key]}
        onChange={(value) => update(key, value as never)}
        labelTooltip={tip}
        status={typeof status === 'string' ? { type: 'error', message: status } : (status ?? undefined)}
      />,
    );
  const range = (
    key: { [K in DraftKey]: Draft[K] extends number ? K : never }[DraftKey],
    label: string,
    min: number,
    max: number,
    step = 1,
    tip?: string,
    isDisabled = false,
  ): Entry =>
    formEntry(
      key,
      `${label} ${tip ?? ''}`,
      <Slider
        key={key}
        label={label}
        labelTooltip={tip}
        value={draft[key]}
        min={min}
        max={max}
        step={step}
        onChange={(value: number) => update(key, value)}
        valueDisplay="text"
        formatValue={(value) => formatSliderValue(value, step)}
        isDisabled={isDisabled}
      />,
    );
  const choose = (
    key: { [K in DraftKey]: Draft[K] extends string ? K : never }[DraftKey],
    label: string,
    options: { value: string; label: string; description?: string }[],
    tip?: string,
  ): Entry =>
    formEntry(
      key,
      `${label} ${tip ?? ''} ${options.map((option) => option.label).join(' ')}`,
      <Selector
        key={key}
        label={label}
        labelTooltip={tip}
        value={draft[key] || 'none'}
        options={options}
        onChange={(value) => update(key, (value === 'none' ? '' : value) as never)}
        presentation="adaptive"
      />,
    );
  const none = { value: 'none', label: 'None' };
  const ordering = [
    { value: 'created', label: 'Created' },
    { value: 'mru', label: 'Recently used' },
    { value: 'alphabetical', label: 'Alphabetical' },
  ];
  const paneBorderOff = !draft.paneSwitchBorderStyle || draft.paneSwitchBorderStyle === 'none';

  // Every tab's settings, which the search filters across tabs.
  const entries: Record<SettingsTab, Entry[]> = {
    general: [
      choose(
        'appearance',
        'Appearance',
        APPEARANCES.map(({ value, label }) => ({ value, label })),
        'Auto follows the system setting.',
      ),
      ...(['dark', 'light'] as const).map((mode) => {
        const label = mode === 'dark' ? 'Dark color scheme' : 'Light color scheme';
        const selected = draft[COLORS_KEY[mode]] || DEFAULT_COLOR_SCHEMES[mode];
        const options = config.color_schemes.map((value) => ({ value, label: colorSchemeLabel(value) }));
        if (team && !config.color_schemes.includes(selected)) {
          options.unshift({
            value: selected,
            label: selected === `[theme-${mode}]` ? 'Server default (inline)' : 'Unavailable',
          });
        }
        return formEntry(
          COLORS_KEY[mode],
          `${label} theme palette`,
          <Selector
            key={mode}
            label={label}
            value={selected}
            hasSearch
            presentation="adaptive"
            options={options}
            onChange={(value) => update(COLORS_KEY[mode], value)}
          />,
        );
      }),
      formEntry(
        'fontChoice',
        'Terminal font Also used for paths, names, and key hints in the UI. font-family',
        <Selector
          key="font"
          label="Terminal font"
          labelTooltip="Also used for paths, names, and key hints in the UI."
          value={fontChoice}
          presentation="adaptive"
          options={[
            {
              type: 'section',
              title: 'Bundled',
              options: config.fonts.map((font) => ({ value: font.family, label: font.family })),
            },
            { type: 'section', title: 'Custom', options: [{ value: FONT_CUSTOM, label: 'Custom…' }] },
          ]}
          onChange={chooseFont}
        />,
      ),
      fontChoice === FONT_CUSTOM && text('fontFamily', 'Font family', 'A font installed on this device.', fontInvalid),
      text('prefix', 'Prefix key', 'Use tmux notation such as C-a, C-b, M-x, or C-Space.', prefixInvalid),
      toggle(
        'vscodeKeys',
        'VS Code keys',
        `${IS_MAC ? 'Cmd' : 'Ctrl'}+Shift+P for the command palette and other VS Code keys, without the prefix.`,
      ),
      formEntry(
        'shellChoice',
        'Shell for new panes shell',
        <Selector
          key="shell"
          label="Shell for new panes"
          value={config.cli_shell ?? shellChoice}
          presentation="adaptive"
          isDisabled={config.cli_shell != null}
          disabledMessage="Set by oodi --shell."
          options={
            config.cli_shell != null
              ? [{ value: config.cli_shell, label: config.cli_shell }]
              : [
                  { value: SHELL_DEFAULT, label: `Default (${config.default_shell})` },
                  ...config.shells.map((shell) => ({
                    value: shell.command,
                    label: shell.label,
                    description: shell.command,
                  })),
                  { type: 'divider' as const },
                  { value: SHELL_CUSTOM, label: 'Custom…' },
                ]
          }
          onChange={chooseShell}
        />,
      ),
      config.cli_shell == null &&
        shellChoice === SHELL_CUSTOM &&
        text('shell', 'Shell command', 'A program, with arguments on Windows (wsl.exe -d Ubuntu).'),
      toggle(
        'animations',
        'Animations',
        'Pane switch borders, panes growing and shrinking as they split and close, and shader wallpapers.',
      ),
      toggle('showPaneTitles', 'Show pane titles', 'Title bar with command, directory, and size above each pane.'),
      choose(
        'startView',
        'Start view',
        [
          { value: 'window', label: 'Last window', description: "The last session's active window." },
          { value: 'page', label: 'Last page', description: 'The page shown last, such as Tasks.' },
        ],
        'What opens when the address names no window or page.',
      ),
      choose('sessionSort', 'Session sort', ordering, 'The order of the session list.'),
      choose(
        'windowSort',
        'Window sort',
        ordering,
        'Windows are numbered in this order, so prefix + 0-9 and next/previous window follow what you see.',
      ),
      choose(
        'editor',
        'Editor',
        [
          {
            value: 'native',
            label: 'oodi',
            description: "oodi's own editor.",
          },
          {
            value: 'neovim',
            label: 'Neovim',
            description:
              "Run headless Neovim with oodi's built-in GUI. Injects config for theming and UI. (Requires Neovim 0.12+ on PATH.)",
          },
          {
            value: 'vscode',
            label: 'VS Code',
            description:
              'Run headless VS Code (code serve-web). Injects an extension to sync theme and font. (Requires VS Code.)',
          },
          {
            value: 'pane',
            label: 'Terminal',
            description: 'Run $EDITOR in the pane.',
          },
          // Team mode turns Neovim and VS Code off.
        ].filter((option) => !config.team_url || (option.value !== 'neovim' && option.value !== 'vscode')),
        'Opens with prefix + e, or from the file browser and Git mode.',
      ),
      toggle(
        'vimMode',
        'Vim mode',
        "Vim keybindings in oodi's editor. :w saves, :q hides it, and a double Esc hides it only from normal mode.",
      ),
      toggle(
        'virtualText',
        'Inline diagnostics',
        "Show errors, warnings, and infos from language servers at the end of their lines in oodi's editor.",
      ),
      toggle('softWrap', 'Soft wrap', "Wrap long lines at the width of oodi's editor."),
      choose('chatAgent', 'Chat agent', CHAT_AGENTS, 'The agent New chat (prefix + A) and oodi chat start.'),
      choose(
        'chatPermissions',
        'Chat permissions',
        [
          { value: 'ask', label: 'Ask', description: 'Ask before edits and commands.' },
          {
            value: 'accept-edits',
            label: 'Accept edits',
            description: 'Edit files without asking; ask before commands.',
          },
          {
            value: 'auto',
            label: 'Auto',
            description: 'The agent decides what needs approval, as its auto mode does.',
          },
          { value: 'bypass', label: 'Bypass', description: 'Never ask. Agents run commands and edit files freely.' },
        ],
        'When chats ask before acting. Applies to chats started afterward.',
      ),
      toggle(
        'chatSuggestions',
        'Chat prompt suggestions',
        "Show the agent's guess at your next prompt in an empty message box (Claude Code). Off, new chats don't ask for it.",
      ),
      formEntry(
        'windowGridCount',
        `Recent windows shown ${WINDOW_GRID_TIP}`,
        <NumberInput
          key="windowGridCount"
          label="Recent windows shown"
          labelTooltip={WINDOW_GRID_TIP}
          value={draft.windowGridCount}
          min={1}
          max={24}
          isIntegerOnly
          onChange={(value) => update('windowGridCount', value)}
        />,
      ),
      range(
        'desktopBackgroundOpacity',
        'Desktop background opacity',
        0,
        1,
        0.01,
        "The theme tint of the macOS desktop app's window: 0 is clear, 1 opaque.",
      ),
    ].filter(isEntry),
    terminal: [
      range('fontSize', 'Terminal font size', 8, 36),
      range(
        'fontWeight',
        'Terminal font weight',
        weightMin,
        weightMax,
        100,
        'Bold text is 200 heavier. Also used for paths, names, and key hints in the UI.',
      ),
      toggle('cursorBlink', 'Blinking cursor'),
      formEntry(
        'scrollback',
        'Scrollback lines history',
        <NumberInput
          key="scrollback"
          label="Scrollback lines"
          value={draft.scrollback}
          min={1}
          max={1_000_000}
          isIntegerOnly
          onChange={(value) => update('scrollback', value)}
        />,
      ),
      toggle(
        'allowTransparency',
        'Allow transparency',
        'Show the wallpaper or desktop through the terminal background.',
      ),
      toggle('disableStdin', 'Disable terminal input', 'Panes show output but ignore typing and pastes.'),
      toggle(
        'macosEditKeys',
        'macOS Cmd editing keys',
        'Cmd+Left/Right, Cmd+Backspace, and Cmd+Delete send C-a, C-e, C-u, and C-k.',
      ),
      range(
        'smoothScrollDuration',
        'Smooth scroll duration (ms)',
        0,
        500,
        10,
        'Scrolling in Neovim and file previews. 0 is instant.',
      ),
      range(
        'cursorAnimationDuration',
        'Cursor animation duration (ms)',
        0,
        500,
        10,
        "The Neovim cursor's slide between cells. 0 is instant.",
      ),
      range(
        'cellBackgroundOpacity',
        'Cell background opacity',
        0,
        1,
        0.05,
        "Neovim's colored cell backgrounds over a transparent background.",
      ),
    ],
    wallpaper: [
      text(
        'wallpaper',
        'Wallpaper URL or path',
        'An image URL, or a local path (absolute or ~/). Drawn beneath the shader layers.',
        wallpaperCheck.status,
      ),
      range('wallpaperOpacity', 'Wallpaper opacity', 0, 1, 0.01),
      range('wallpaperBlur', 'Wallpaper blur', 0, 40, 0.5),
      range('wallpaperSaturate', 'Wallpaper saturation', 0, 3, 0.05, '0 is grayscale, 1 normal color.'),
      range('wallpaperSpeed', 'Wallpaper speed', 0, 10, 0.05, 'Shader animation speed: 0 is frozen, 1 normal.'),
      range('wallpaperFps', 'Wallpaper frame rate', 10, 60, 1, 'A cap for shaders. Lower is cheaper.'),
      range(
        'wallpaperResolution',
        'Wallpaper resolution',
        0.1,
        1,
        0.05,
        'Shader render scale relative to the screen. Lower is cheaper.',
      ),
      toggle('wallpaperFollowsMouse', 'Follow mouse cursor', 'Drives interactive effects from the pointer.'),
      toggle(
        'wallpaperFollowsKeyboard',
        'Follow keyboard input',
        'Drives interactive effects from the active terminal cursor.',
      ),
      plainEntry(
        'wallpaperShaders',
        'Shader layers generators effects',
        <ShaderLayerStack
          key="shaders"
          layers={draft.wallpaperShaders}
          onChange={(layers) => update('wallpaperShaders', layers)}
        />,
      ),
    ],
    effects: [
      range(
        'backdropBlur',
        'Modal backdrop blur (px)',
        0,
        50,
        0.5,
        'Behind dialogs such as Go to and the file browser.',
      ),
      range('backdropDim', 'Modal backdrop dimming', 0, 1, 0.05, 'Behind dialogs such as Go to and the file browser.'),
      range('popupOpacity', 'Editor popup opacity', 0, 1, 0.05, 'Completions, hovers, and pickers in the editors.'),
      range(
        'popupBlur',
        'Editor popup blur (px)',
        0,
        50,
        0.5,
        "Completions, hovers, and pickers in the editors, and Neovim floats made translucent by 'winblend'.",
      ),
      withTerms(
        range('toolbarOpacity', 'Toolbar opacity', 0, 1, 0.05, 'The side bar, location and status bars, and pages.'),
        TOOLBAR_TERMS,
      ),
      withTerms(
        range('toolbarBlur', 'Toolbar blur (px)', 0, 80, 1, 'The side bar, location and status bars, and pages.'),
        TOOLBAR_TERMS,
      ),
      withTerms(
        range(
          'toolbarSaturate',
          'Toolbar saturation',
          0,
          3,
          0.05,
          'Of what shows through the side bar, location and status bars, and pages.',
        ),
        TOOLBAR_TERMS,
      ),
      choose(
        'paneSwitchBorderStyle',
        'Pane switch animation',
        [none, ...PANE_BORDER_STYLES.map((item) => ({ value: item.id, label: item.label }))],
        'Draws the line along the top of the pane you switch to, unless Animations is off.',
      ),
      range('paneSwitchBorderSpeed', 'Pane switch duration (s)', 0.05, 1, 0.01, undefined, paneBorderOff),
    ],
    keybinds: bindingRows.map((row) => {
      const field = row.group === 'pages' ? 'pageKeyOverrides' : 'keyOverrides';
      const note = takenNote(row, config, draft.prefix.trim() || config.prefix);
      const group = KEY_GROUPS[row.group];
      return {
        ...listEntry(
          `bind:${row.group}:${row.action}`,
          `${group.terms} ${actionLabel(row.action)} ${row.action} ${keyText(row.key)} ${note}`,
          <KeyBindField
            key={`${row.group}:${row.action}`}
            label={actionLabel(row.action)}
            value={row.unbound ? '' : row.key}
            note={note}
            onChange={(key) => {
              setEdits((current) => {
                const bindings = { ...current[field] };
                delete bindings[row.action];
                // A different draft binding may have displaced the original key.
                const without = { ...current, [field]: bindings };
                const fallback = keyRows(config, {
                  keys: { ...config.keys, ...without.keyOverrides },
                  pageKeys: { ...config.page_keys, ...without.pageKeyOverrides },
                }).find((item) => item.group === row.group && item.action === row.action);
                if (key !== fallback?.key || fallback.unbound || fallback.taken.some((item) => item.key === key))
                  bindings[row.action] = key;
                const next = { ...current };
                if (Object.keys(bindings).length) next[field] = bindings;
                else delete next[field];
                return next;
              });
            }}
          />,
        ),
        group: group.label,
      };
    }),
    notifications: [
      plainEntry(
        'osPermission',
        'OS notifications preference browser permission allow blocked hidden unfocused',
        <NotificationStatus enabled={config.notifications.os} />,
      ),
      toggle('osNotifications', 'OS notifications preference', 'Alert while oodi is hidden or unfocused.'),
      choose('osNotificationLevel', 'Minimum level', [
        { value: 'info', label: 'Info and above' },
        { value: 'success', label: 'Success and above' },
        { value: 'attention', label: 'Attention and error' },
        { value: 'error', label: 'Errors only' },
      ]),
    ],
    connect: [
      plainEntry(
        'connect',
        'Connect remote access relay passkeys sign in invite',
        connect ? <ConnectSettings key="connect" status={connect} exit={exit} /> : <ConnectSetup key="connect" />,
      ),
    ],
    account: me?.id
      ? [
          plainEntry(
            'account',
            'Account name email passkeys sign out everywhere',
            <AccountSettings key="account" form={account} exit={exit} />,
          ),
        ]
      : [],
    members:
      me?.role === 'admin'
        ? [
            plainEntry(
              'members',
              'Members team invite role admin disable remove',
              <MembersSettings key="members" me={me} />,
            ),
          ]
        : [],
    logging: [
      text('consoleLevel', 'Console level', `What oodi writes to standard error. ${LOG_LEVEL_TIP}`),
      text('fileLevel', 'File level', `What oodi writes to its log file. ${LOG_LEVEL_TIP}`),
    ],
  };

  const scopedEntries = (value: SettingsTab, items: Entry[]) => {
    if (!team || !isConfigView(value)) return renderEntries(items);
    const local = items.filter(browserEntry);
    const sharedItems = items.filter((entry) => !browserEntry(entry));
    return (
      <>
        {local.length > 0 && (
          <>
            <HStack wrap="wrap" gap={2} vAlign="center" hAlign="between">
              <Heading level={5}>This browser</Heading>
              {local.some(displayEntry) && (
                <Button
                  label="Use server defaults"
                  size="sm"
                  onClick={resetBrowser}
                  tooltip="Clear all display choices in this browser, including terminal fonts."
                  isDisabled={saving || (!hasPersonal && !Object.keys(preferences).length)}
                />
              )}
            </HStack>
            {renderEntries(local)}
          </>
        )}
        {sharedItems.length > 0 && (
          <>
            <Heading level={5}>Shared with everyone</Heading>
            {renderEntries(sharedItems)}
          </>
        )}
      </>
    );
  };

  // Tabs with nothing to show (Account and Members outside team mode) are left out.
  const shownViews = VIEWS.filter((value) => value === 'file' || entries[value].length > 0);
  // A tab that went away (Members, for an admin just demoted) goes back to General.
  const tabShown = shownViews.includes(tab);
  useEffect(() => {
    if (!tabShown) setTab('general');
  }, [tabShown]);
  // Leaving the wide layout keeps showing its section, or its search above the list.
  useEffect(() => {
    if (!compact) setBrowsing(false);
    else if (searching) setBrowsing(true);
  }, [compact, searching]);
  const sections = useListFocus({ itemSelector: '[data-tab-value]', wrap: true });
  const focusSection = useCallback(
    () => sections.listRef.current?.querySelector<HTMLElement>(`[data-tab-value="${tab}"]`)?.focus(),
    [sections.listRef, tab],
  );
  // Follow the list and its sections, and recover focus from what a layout change removed.
  const lastPlace = useRef<typeof place>(undefined);
  useLayoutEffect(() => {
    const from = lastPlace.current;
    lastPlace.current = place;
    // The dialog focuses its title on opening.
    if (!from) return;
    const lost = !document.activeElement || document.activeElement === document.body;
    const moved = (from === 'list' && place === 'section') || (from === 'section' && place === 'list');
    if (!lost && !moved) return;
    if (place === 'section') dialogRef.current?.querySelector<HTMLElement>('h2')?.focus();
    else if (place === 'search') searchRef.current?.focus();
    else focusSection();
  }, [place, searching, tab, focusSection]);
  // Keep the shown section's row in view as it or the list's room changes. Focus may be elsewhere.
  const navRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = navRef.current;
    const list = sections.listRef.current;
    if (place !== 'wide' || searching || !panel || !list) return;
    const observer = new ResizeObserver(() =>
      list.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }),
    );
    observer.observe(panel);
    observer.observe(list);
    return () => observer.disconnect();
  }, [place, searching, tab, sections.listRef]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = SETTINGS_TABS.map((value) => ({
    tab: value,
    found: entries[value].filter((item) => matchesQuery(TAB_LABELS[value], item, words)),
  })).filter(({ found }) => found.length > 0);
  const fileFound = searching && words.every((word) => FILE_TERMS.includes(word));
  const resultCount = results.reduce((sum, { found }) => sum + found.length, 0);

  const configSection = searching
    ? results.some(({ tab }) => isConfigView(tab))
    : place !== 'list' && isConfigView(tab);
  // Compact layouts have Close in the header alone.
  const configActions = configSection && (!compact || showFile || showSave || dirty.size > 0);
  const scope = team ? 'the team' : 'all tabs';
  const serverNote = config.has_overrides
    ? `Temporary settings affect ${scope} until restart or config reload.${showSave ? ' Save writes all overrides to config.toml.' : ''}`
    : `Apply changes server settings for ${scope} until restart or config reload. Save writes to config.toml.`;
  const actionsNote = (
    <Text type="supporting" color="secondary">
      {team && (!hasShared || hasPersonal) && 'Display choices stay in this browser. '}
      {(!hasPersonal || hasShared || config.has_overrides) && serverNote}
    </Text>
  );
  const filePanel = (
    <VStack
      gap={4}
      id="settings-file"
      role="group"
      data-tab-panel
      aria-label={VIEW_LABELS.file}
      className="h-full min-h-fit"
    >
      <SegmentedControl
        label="Config format"
        size="sm"
        value={fileFormat}
        onChange={(value) => {
          const format = value as FileFormat;
          setFileFormat(format);
          try {
            localStorage.setItem(FILE_FORMAT_KEY, format);
          } catch {
            // Remembering the choice is best effort.
          }
        }}
      >
        <SegmentedControlItem value="toml" label="config.toml" />
        <SegmentedControlItem value="nix" label="Home Manager" />
      </SegmentedControl>
      <div className="relative min-h-40 flex-1 [&>.astryx-field]:h-full">
        <TextArea
          label={`Generated ${FILE_FORMAT_NAMES[fileFormat]}`}
          isLabelHidden
          value={configText}
          status={configPreview.error ? { type: 'error', message: configPreview.error } : undefined}
          isReadOnly
          hasSpellCheck={false}
          statusVariant="detached"
          controlClassName="h-full [&_textarea]:h-full [&_textarea]:resize-none [&_textarea]:pr-10 [&_textarea]:font-mono"
        />
        <IconButton
          variant="ghost"
          size="sm"
          icon={<Icon icon={isCopied ? 'check' : 'copy'} size="sm" color="inherit" />}
          tooltip="Copy"
          label={isCopied ? 'Copied' : `Copy ${FILE_FORMAT_NAMES[fileFormat]}`}
          onClick={() => void copy(configText)}
          isDisabled={configPreview.isStale || !configText}
          className="absolute top-2 right-2"
        />
      </div>
    </VStack>
  );

  const matches = new Map((searching ? results : []).map(({ tab, found }) => [tab as SettingsView, found.length]));
  const nav = (
    <LayoutPanel
      ref={navRef}
      padding={2}
      width={compact ? '100%' : 200}
      hasDivider={!compact}
      role="navigation"
      label="Settings sections"
    >
      <VStack
        ref={sections.listRef as RefObject<HTMLDivElement>}
        data-tab-strip
        onKeyDown={(e) => {
          const from = document.activeElement;
          sections.handleKeyDown(e);
          const to = document.activeElement as HTMLElement;
          // As in a tab strip, arrows show the section they reach.
          if (place === 'wide' && !searching && to !== from) setTab(to.dataset.tabValue as SettingsView);
        }}
      >
        {shownViews.map((value) => {
          const label = VIEW_LABELS[value];
          const count = matches.get(value);
          return (
            <SideNavItem
              key={value}
              label={label}
              aria-label={count ? `${label}, ${count} found` : undefined}
              data-tab-value={value}
              tabIndex={compact || value === tab ? 0 : -1}
              size={roomy || compact ? 'md' : 'sm'}
              className={touch ? 'h-11 scroll-my-2' : 'scroll-my-2'}
              isSelected={!searching && value === tab}
              onClick={() => openSection(value)}
              endContent={
                compact ? (
                  <Icon icon={ChevronRight} size="sm" color="secondary" />
                ) : count ? (
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    {count}
                  </Text>
                ) : undefined
              }
            />
          );
        })}
      </VStack>
    </LayoutPanel>
  );

  const settings = (
    <Dialog
      ref={dialogRef}
      isOpen
      aria-label="Settings"
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
      purpose="form"
      {...dialogSize('L', { fixed: true, fullscreen: compact })}
      // No blur or dim: the app behind previews the changes.
      className="btm-clear-backdrop"
      // Clicking text keeps focus here, so Tab still reaches the handler.
      tabIndex={-1}
      onKeyDown={(e) => {
        if (escapeClearsSearch(e, searching)) {
          clearSearch();
          return;
        }
        if (
          typeToSearch(e, () => {
            // The search field is above the list.
            if (inSection) flushSync(() => setBrowsing(true));
            return searchRef.current;
          })
        )
          return;
        if (searching || e.defaultPrevented) return;
        if (place === 'list') {
          if (e.key === 'ArrowDown' && (e.target as Element).matches('h2, dialog')) {
            e.preventDefault();
            focusSection();
          }
          const row = (e.target as Element).closest<HTMLElement>('[data-tab-value]');
          if (row && e.key === 'ArrowRight' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
            e.preventDefault();
            openSection(row.dataset.tabValue as SettingsView);
          }
        } else if (inSection || !cycleTabs(e, shownViews, tab, setTab))
          enterTabPanel(e, (e.target as Element).closest(TABLIST) ? 'ArrowRight' : 'ArrowDown');
      }}
    >
      <Layout
        header={
          <DialogHeader
            title={inSection ? VIEW_LABELS[tab] : 'Settings'}
            startContent={
              inSection && (
                <IconButton
                  variant="ghost"
                  icon={<Icon icon={ChevronLeft} size="sm" color="inherit" />}
                  label="All settings"
                  // Center on the title, as the header does Close.
                  className={touch ? '-my-3.5 -ms-3 -me-2 size-11' : '-my-2 -ms-2'}
                  onClick={() => setBrowsing(true)}
                />
              )
            }
            subtitle={compact && pending && <span role="status">{pending}</span>}
            endContent={
              !compact && (
                <Text type="supporting" role="status">
                  {pending}
                </Text>
              )
            }
            hasDivider={inSection}
            onOpenChange={(open) => {
              if (!open) goBack();
            }}
          />
        }
        content={
          <Layout
            header={
              !inSection && (
                <LayoutHeader hasDivider={!compact || searching} className="-mt-3">
                  <TextInput
                    ref={(input) => {
                      searchRef.current = input;
                      plainTextInput(input);
                    }}
                    label="Search settings"
                    isLabelHidden
                    placeholder="Search settings"
                    startIcon={Search}
                    hasClear
                    autoComplete="off"
                    value={query}
                    onChange={setQuery}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowDown' || (!searching && place !== 'list')) return;
                      e.preventDefault();
                      if (searching) firstControl(resultsRef.current)?.focus();
                      else focusSection();
                    }}
                  />
                  {/* Mounted throughout, so screen readers announce changes from the search field. */}
                  <VisuallyHidden as="div" role="status" id="settings-search-status">
                    {!searching
                      ? ''
                      : resultCount
                        ? `${resultCount} ${resultCount === 1 ? 'setting' : 'settings'} found`
                        : fileFound
                          ? 'Config file section found'
                          : `No settings match “${query.trim()}”.`}
                  </VisuallyHidden>
                </LayoutHeader>
              )
            }
            start={(place === 'wide' || place === 'list') && nav}
            content={
              place !== 'list' && (
                // The settings scroll above the actions. Without room for both, all of it scrolls.
                <div className="flex h-full flex-col overflow-y-auto">
                  {/* Keyed so each section starts at the top. */}
                  <LayoutContent
                    key={searching ? 'search' : tab}
                    padding={compact ? 4 : 6}
                    style={{ minHeight: '6rem' }}
                    inert={submitting !== null}
                  >
                    {showFile ? (
                      filePanel
                    ) : !searching && tab !== 'file' ? (
                      <VStack gap={4} id={`settings-${tab}`} role="group" data-tab-panel aria-label={TAB_LABELS[tab]}>
                        {scopedEntries(tab, entries[tab])}
                      </VStack>
                    ) : results.length || fileFound ? (
                      <VStack ref={resultsRef} gap={8} role="region" aria-label="Search results">
                        {results.map(({ tab: value, found }) => (
                          <VStack key={value} gap={4} role="group" aria-label={TAB_LABELS[value]}>
                            <Heading level={4}>{TAB_LABELS[value]}</Heading>
                            {scopedEntries(value, found)}
                          </VStack>
                        ))}
                        {fileFound && (
                          <HStack key="file" gap={2} vAlign="center" hAlign="between">
                            <Heading level={4}>{VIEW_LABELS.file}</Heading>
                            <Button label="Open Config file" onClick={() => openSection('file')} />
                          </HStack>
                        )}
                      </VStack>
                    ) : (
                      <Text color="secondary">No settings match “{query.trim()}”.</Text>
                    )}
                    {configActions && short && <div className="pt-4">{actionsNote}</div>}
                  </LayoutContent>
                  {configActions && (
                    <LayoutFooter hasDivider>
                      <VStack gap={2}>
                        {!short && actionsNote}
                        <HStack gap={2} wrap="wrap" hAlign="end" vAlign="center">
                          {showFile && (
                            <Button
                              label={resetLabel}
                              onClick={() => setConfirm('reset')}
                              isDisabled={saving || !config.has_overrides}
                            />
                          )}
                          {!compact && <Button label="Close" onClick={goBack} isDisabled={saving} />}
                          {dirty.size > 0 && (
                            <Button
                              label={applyLabel}
                              variant={showSave ? 'secondary' : 'primary'}
                              onClick={() => void submit('apply')}
                              isLoading={submitting === 'apply'}
                              isDisabled={invalid || (saving && submitting !== 'apply')}
                            />
                          )}
                          {showSave && (
                            <Button
                              label={hasPersonal ? 'Save to browser and config.toml' : 'Save to config.toml'}
                              variant="primary"
                              onClick={() => void submit('save')}
                              isLoading={submitting === 'save'}
                              isDisabled={invalid || (saving && submitting !== 'save')}
                            />
                          )}
                        </HStack>
                      </VStack>
                    </LayoutFooter>
                  )}
                </div>
              )
            }
          />
        }
      />
    </Dialog>
  );
  return (
    <>
      {settings}
      <AlertDialog
        isOpen={!!confirm && confirm !== 'reset'}
        onOpenChange={(open) => !open && setConfirm(null)}
        width={alertWidth}
        title="Discard changes?"
        description={
          account.changed
            ? pendingCount
              ? 'Your profile edits and pending settings will be lost. Previews will end.'
              : 'Your unsaved profile edits will be lost.'
            : 'Your pending settings will be lost and previews will end.'
        }
        cancelLabel="Keep editing"
        actionLabel={confirm && confirm !== 'reset' ? confirm.label : 'Discard changes'}
        onAction={() => {
          if (!confirm || confirm === 'reset') return;
          setConfirm(null);
          confirm.discard();
        }}
      />
      <AlertDialog
        isOpen={confirm === 'reset'}
        onOpenChange={(open) => !open && !saving && setConfirm(null)}
        width={alertWidth}
        title={`${resetLabel}?`}
        description={`Remove all temporary overrides for ${team ? 'everyone on this server' : 'all tabs'} and restore the last loaded config.toml and defaults. The file${team ? ', browser choices' : ''} and pending edits stay unchanged.`}
        actionLabel={resetLabel}
        isActionLoading={submitting === 'reset'}
        onAction={() => void reset()}
      />
    </>
  );
}
