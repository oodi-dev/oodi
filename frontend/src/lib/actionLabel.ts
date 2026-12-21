import type { PopupBinding } from '../generated/protocol';

const WORDS: Record<string, string> = {
  latex: 'LaTeX',
  neovim: 'Neovim',
  vscode: 'VS Code',
};

/** The page actions. */
const AGENTS_PAGE_LABELS: Record<string, string> = {
  'agents-needs-you': 'Needs you page',
  'agents-epics': 'Epics page',
  'agents-tasks': 'Tasks page',
  'agents-workspaces': 'Workspaces page',
  'agents-sessions': 'Sessions page',
  'agents-live': 'Live agents page',
  'agents-usage': 'Usage page',
};

/** Navigation between pages and windows, whose action IDs predate the one frame. */
const NAVIGATION_LABELS: Record<string, string> = {
  agents: 'Toggle last page and window',
  panes: 'Return to window',
  parent: 'Up a level',
  'location-menu': 'Location menu',
};

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The `[[popup]]` binding a `popup-<index>` action runs. */
export function popupIndex(action: string): number | null {
  const match = /^popup-(\d+)$/.exec(action);
  return match ? Number(match[1]) : null;
}

/** Sentence-case label for a kebab-case keybinding action, e.g. `split-vertical` → `Split vertical`. */
export function actionLabel(action: string, popups?: PopupBinding[]): string {
  const popup = popupIndex(action);
  if (popup !== null) {
    const binding = popups?.[popup];
    return binding ? `Popup: ${binding.title ?? binding.command}` : 'Popup';
  }
  const page = AGENTS_PAGE_LABELS[action] ?? NAVIGATION_LABELS[action];
  if (page) return page;
  return capitalize(
    action
      .split('-')
      .map((word) => WORDS[word] ?? word)
      .join(' '),
  );
}
