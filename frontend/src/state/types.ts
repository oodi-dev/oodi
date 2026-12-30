// Shared wire types are generated from Rust by `just protocol`.
import type { Command, GuestShell } from '../generated/protocol';
export type {
  PaneSnapshot as PaneState,
  PaneGit,
  Layout as LayoutNode,
  WindowSnapshot as WindowState,
  SessionSnapshot as SessionState,
  SessionSummary,
  Bind,
  Command,
  TerminalOptions,
  Theme,
  BaseTheme,
  Appearance,
  ColorMode,
  SessionSort,
  WindowSort,
  AgentState,
  AgentStatus,
  FontEntry,
  ClientConfig,
  GuestShell,
  Runtime,
} from '../generated/protocol';

/**
 * In-browser command prompt / picker, tmux-style.
 * - `prompt`: a text input whose value, on submit, becomes the payload of `action`.
 * - `picker`: a selectable list of sessions (plus a synthetic "new session" entry).
 */
/** A flat row in the choose-tree overlay. */
export type TreeNode =
  | { kind: 'session'; id: string; name: string }
  | {
      kind: 'window';
      id: string;
      sessionId: string;
      sessionName: string;
      name: string;
      /** Backend index (position in `session.windows`) — the `switch_window` index. */
      index: number;
      /** Position in the sorted display order — the number shown and the hotkey. */
      displayIndex: number;
      active: boolean;
    }
  | {
      kind: 'pane';
      id: string;
      sessionId: string;
      sessionName: string;
      windowId: string;
      index: number;
      active: boolean;
      title: string | null;
      cwd: string | null;
    };

export interface PickerItem {
  id: string;
  label: string;
  active?: boolean;
}

/** A view with its own prefix key table. */
export type KeyView = 'windows' | 'pages';

export type Overlay =
  | { mode: 'info'; title: string; tab?: 'about' | 'system' | 'health' }
  | { mode: 'config-error'; title: string }
  | { mode: 'sandbox' }
  | { mode: 'kill-session'; targetSessionId: string }
  | {
      mode: 'prompt';
      value: string;
      action: PromptAction;
      targetSessionId?: string;
      /** The pane `new-worktree` branches from. */
      targetPaneId?: string;
      /** `new-session` in the Multipass sandbox, once chosen. */
      sandbox?: NewSessionSandbox;
    }
  /** `view`: the view key help opened from, whose bindings it shows first. */
  | { mode: 'keys'; title: string; view: KeyView }
  | { mode: 'command'; title: string; commands: Command[] }
  | {
      mode: 'confirm';
      /** Asks about the action by name: `Kill pane?` */
      title: string;
      /** What happens, without repeating the title. */
      description: string;
      /** Names the action again: `Kill pane` */
      actionLabel: string;
      onConfirm: () => void;
      returnTo?: Overlay;
    }
  | {
      mode: 'picker';
      title: string;
      items: PickerItem[];
      onSelect: (id: string) => void;
      /** A menu: Enter picks with this hint, and nothing is applied before. */
      pickLabel?: string;
    };

/** What the user can do with the Multipass instance. */
export type SandboxAction = 'start' | 'stop' | 'force-stop' | 'restart' | 'delete';

export interface NewSessionSandbox {
  enabled: boolean;
  mount: string;
  shell: GuestShell;
}

export type PromptAction = 'rename-window' | 'rename-session' | 'new-session' | 'new-worktree';

/** A prompt's dialog title. */
export const PROMPT_TITLES: Record<PromptAction, string> = {
  'rename-window': 'Rename window',
  'rename-session': 'Rename session',
  'new-session': 'New session',
  'new-worktree': 'New worktree',
};

export interface LayoutRect {
  paneId: string;
  top: number;
  left: number;
  width: number;
  height: number;
  /** Where the box animates from, when a layout change moved it (`lib/paneMotion.ts`). */
  from?: { top: number; left: number; width: number; height: number };
  /** Raised above other panes until a zoom settles back or the narrow layout ends. */
  raised?: 'zoom' | 'narrow';
}
