import type { PopupBinding } from '../generated/protocol';

const WORDS: Record<string, string> = {
  latex: 'LaTeX',
  neovim: 'Neovim',
  vscode: 'VS Code',
};

/** The page actions. */
const PAGE_LABELS: Record<string, string> = {
  'page-needs-you': 'Needs you page',
  'page-epics': 'Epics page',
  'page-tasks': 'Tasks page',
  'page-workspaces': 'Workspaces page',
  'page-live': 'Live agents page',
  'page-usage': 'Usage page',
  'page-resources': 'Resources page',
};

/** Navigation between pages, windows, and the ladder. */
const NAVIGATION_LABELS: Record<string, string> = {
  'toggle-page': 'Toggle last page and window',
  'page-sessions': 'Sessions (last window)',
  parent: 'Up a level',
  'session-menu': 'Open session menu',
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
  const page = PAGE_LABELS[action] ?? NAVIGATION_LABELS[action];
  if (page) return page;
  return capitalize(
    action
      .split('-')
      .map((word) => WORDS[word] ?? word)
      .join(' '),
  );
}
