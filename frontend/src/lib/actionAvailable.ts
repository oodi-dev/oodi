import type { ClientConfig } from '../state/types';

/** Actions this server can't run for this tab, as surfaces team mode or the relay turn off, or without Multipass. */
const UNAVAILABLE: Record<string, (config: ClientConfig | null) => boolean> = {
  'editor-neovim': (config) => !config?.editors.includes('neovim'),
  'editor-vscode': (config) => !config?.editors.includes('vscode'),
  'shut-down-neovim': (config) => !config?.editors.includes('neovim'),
  'shut-down-vscode': (config) => !config?.editors.includes('vscode'),
  browser: (config) => !config?.browser,
  sandbox: (config) => !config?.multipass,
  // Only members sign in; elsewhere the token does.
  'sign-out': (config) => !config?.team_url,
};

/** Whether the palette, key help, and Settings offer `action`; its bound key still says why it's off. */
export const actionAvailable = (action: string, config: ClientConfig | null) => !UNAVAILABLE[action]?.(config);
