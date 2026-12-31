import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Bind, ClientConfig, KeyView } from '../state/types';
import { viewBinds } from '../lib/viewKeys';
import { getPrefix, getSmoothScrollDuration, getVscodeKeys } from '../state/configDefaults';
import { EditorKeys } from './EditorKeys';
import { actionLabel } from '../lib/actionLabel';
import { actionAvailable } from '../lib/actionAvailable';
import { EDITOR_COMMANDS } from '../lib/nativeEditor/registry';
import { cmKeyCap, editorKeyRows } from '../lib/nativeEditor/keyHelp';
import { OPEN_SETTINGS, workbenchKeys } from '../lib/workbenchKeys';
import { smoothScrollBy } from '../lib/smoothScroll';
import { cycleTabs, enterTabPanel } from '../lib/tabKeys';
import { Dialog, DialogBody } from '../ui/Dialog';
import { KeyCap } from '../ui/KeyCap';
import { List, ListRow } from '../ui/ListRow';
import { Tab, TabList, TabPanel, Tabs } from '../ui/Tabs';
import { Heading, Text } from '../ui/Text';

/** The page actions. */
const PAGE_ACTIONS = [
  'page-needs-you',
  'page-epics',
  'page-tasks',
  'page-workspaces',
  'page-live',
  'page-usage',
  'page-resources',
];

/** Ordered keybinding-help sections, each matching a set of action names. */
export const KEY_SECTIONS: { title: string; actions: string[] }[] = [
  {
    title: 'Navigation',
    actions: ['toggle-page', 'return-to-window', 'page-sessions', 'parent', 'session-menu', ...PAGE_ACTIONS],
  },
  {
    title: 'Create',
    actions: ['new-task', 'new-epic', 'new-workspace', 'new-chat'],
  },
  {
    title: 'Panes',
    actions: [
      'split-horizontal',
      'split-vertical',
      'navigate-left',
      'navigate-right',
      'navigate-up',
      'navigate-down',
      'resize-pane-left',
      'resize-pane-right',
      'resize-pane-up',
      'resize-pane-down',
      'resize-pane-left-5',
      'resize-pane-right-5',
      'resize-pane-up-5',
      'resize-pane-down-5',
      'zoom-pane',
      'kill-pane',
      'next-pane',
      'last-pane',
      'swap-pane-back',
      'swap-pane-forward',
      'next-layout',
      'display-panes',
      'capture-pane',
      'search-pane',
      'scroll-page-up',
      'scroll-page-down',
      'paste-clipboard',
      'toggle-latex',
      'file-browser',
      'git-view',
      'process-view',
      'editor',
      'editor-native',
      ...EDITOR_COMMANDS,
      'editor-neovim',
      'editor-vscode',
      'shut-down-neovim',
      'shut-down-vscode',
      'browser',
      'toggle-chat',
    ],
  },
  {
    title: 'Windows',
    actions: [
      'new-window',
      'next-window',
      'prev-window',
      'last-window',
      'rename-window',
      'recent-windows',
      'kill-window',
      'new-worktree',
      'remove-worktree',
    ],
  },
  {
    title: 'Sessions',
    actions: ['new-session', 'rename-session', 'kill-session', 'next-session', 'prev-session', 'last-session'],
  },
  {
    title: 'General',
    actions: [
      'go-to',
      'command-palette',
      'list-keys',
      'toggle-key-overlay',
      'sandbox',
      'dismiss-notifications',
      'sign-out',
      'choose-appearance',
      'choose-colors',
      'choose-font',
      'choose-font-weight',
    ],
  },
];

/** Unique actions of a keybinding-help section, each with all of its keys. */
function sectionBinds(actions: string[], binds: Bind[]): { action: string; keys: string[] }[] {
  return actions.flatMap((action) => {
    const keys = binds.filter((bind) => bind.action === action).map((bind) => bind.key);
    return keys.length ? [{ action, keys }] : [];
  });
}

type KeySection = { title: string; actions: string[] };

/**
 * A view's sections: its own actions first, then the shared ones. The page
 * actions are shared, but the pages' own keys, so they're listed as theirs.
 */
function viewSections(
  view: KeyView,
  binds: Bind[],
  config: ClientConfig | null,
): { own: KeySection[]; shared: KeySection[] } {
  const shared = new Set(config?.shared_actions ?? []);
  const isOwn = (action: string) => !shared.has(action) || (view === 'pages' && PAGE_ACTIONS.includes(action));
  const sections =
    view === 'pages'
      ? [
          { title: 'Pages', actions: PAGE_ACTIONS },
          ...KEY_SECTIONS.map((section) =>
            section.title === 'Navigation'
              ? { ...section, actions: section.actions.filter((action) => !PAGE_ACTIONS.includes(action)) }
              : section,
          ),
        ]
      : KEY_SECTIONS;
  const other = (own: boolean) => ({
    title: 'Other',
    actions: [
      ...new Set(
        binds
          .map((bind) => bind.action)
          .filter((action) => isOwn(action) === own && !sections.some((section) => section.actions.includes(action))),
      ),
    ],
  });
  const pick = (own: boolean) =>
    [...sections, other(own)]
      .map((section) => ({ ...section, actions: section.actions.filter((action) => isOwn(action) === own) }))
      .filter((section) => sectionBinds(section.actions, binds).length);
  return { own: pick(true), shared: pick(false) };
}

type KeysTab = KeyView | 'root' | 'vscode' | 'editor';

const TAB_LABELS: Record<KeysTab, string> = {
  windows: 'Windows',
  pages: 'Pages',
  root: 'No prefix',
  vscode: 'Shortcuts',
  editor: 'Editor',
};

const VIEW_NAMES: Record<KeyView, string> = { windows: 'In windows', pages: 'On pages' };

/** A section's rows: each action with its keys. */
function KeySectionList({
  section,
  binds,
  config,
}: {
  section: KeySection;
  binds: Bind[];
  config: ClientConfig | null;
}) {
  const id = useId();
  return (
    <section className="flex flex-col gap-1" data-key-section={section.title}>
      <Heading level={4} id={id}>
        {section.title}
      </Heading>
      <List divided aria-labelledby={id}>
        {sectionBinds(section.actions, binds).map(({ action, keys }) => (
          <ListRow
            key={action}
            title={actionLabel(action, config?.popups)}
            meta={keys.map((key) => (
              <KeyCap key={key} keys={key} />
            ))}
          />
        ))}
      </List>
    </section>
  );
}

/** A view's prefix bindings, its own then the shared ones. */
function ViewKeys({ view, config }: { view: KeyView; config: ClientConfig | null }) {
  // Off surfaces' actions aren't offered (`actionAvailable`), as in the palette.
  const binds = viewBinds(config, view).filter((bind) => actionAvailable(bind.action, config));
  const { own, shared } = viewSections(view, binds, config);
  return (
    <>
      <Text color="secondary">
        {VIEW_NAMES[view]}, press {getPrefix(config)}, then a key.
      </Text>
      {own.length ? (
        <div className="flex flex-col gap-4" data-key-group="own">
          <Heading level={3}>{VIEW_NAMES[view]}</Heading>
          {own.map((section) => (
            <KeySectionList key={section.title} section={section} binds={binds} config={config} />
          ))}
        </div>
      ) : null}
      {shared.length ? (
        <div className="flex flex-col gap-4" data-key-group="shared">
          <div className="flex flex-col gap-1">
            <Heading level={3}>Shared actions</Heading>
            <Text color="secondary">Actions of windows and pages. Each tab shows the keys they have there.</Text>
          </div>
          {shared.map((section) => (
            <KeySectionList key={section.title} section={section} binds={binds} config={config} />
          ))}
        </div>
      ) : null}
    </>
  );
}

export function KeysDialog({
  title,
  view,
  config,
  onClose,
}: {
  title: string;
  /** The view key help opened from: its bindings come first. */
  view: KeyView;
  config: ClientConfig | null;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<KeysTab>(view);
  const keysRef = useRef<HTMLDivElement>(null);
  const tabs: KeysTab[] = [
    view,
    view === 'pages' ? 'windows' : 'pages',
    ...(config?.root_binds.length ? ['root' as const] : []),
    ...(getVscodeKeys(config) ? ['vscode' as const] : []),
    ...(config ? ['editor' as const] : []),
  ];
  const shown = tabs.includes(tab) ? tab : view;
  const dialogRef = useRef<HTMLDialogElement>(null);
  // A tab the config removed falls back to the view's, keeping focus in the dialog.
  useLayoutEffect(() => {
    if (shown === tab) return;
    setTab(shown);
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.querySelector<HTMLElement>('[role="tab"]')?.focus();
  });
  return (
    <Dialog
      ref={dialogRef}
      open
      onClose={onClose}
      size="L"
      // One height, so switching tabs doesn't resize the dialog.
      fixed
      flush
      title={title}
      onKeyDown={(event) => {
        if (cycleTabs(event, tabs, shown, setTab) || enterTabPanel(event)) return;
        const direction = !event.ctrlKey ? 0 : event.key === 'd' ? 1 : event.key === 'u' ? -1 : 0;
        const viewport = keysRef.current;
        if (direction && viewport) {
          event.preventDefault();
          smoothScrollBy(viewport, direction * (viewport.clientHeight / 2), getSmoothScrollDuration(config));
        }
      }}
    >
      <Tabs value={shown} onChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabList label={title} divided className="px-1">
          {tabs.map((id) => (
            <Tab key={id} value={id}>
              {TAB_LABELS[id]}
            </Tab>
          ))}
        </TabList>
        {/* Keyed so each panel starts at the top. */}
        <DialogBody key={shown} ref={keysRef}>
          {config && (
            <TabPanel value="root" className="flex flex-col gap-2" data-root-key-help>
              <Text color="secondary">
                Without the prefix, from config.toml's [root-keys], while a terminal or popup has focus.
              </Text>
              <List divided aria-label={TAB_LABELS.root}>
                {config.root_binds
                  .filter(({ action }) => actionAvailable(action, config))
                  .map(({ action, key }) => (
                    <ListRow key={action} title={actionLabel(action, config.popups)} meta={<KeyCap keys={key} />} />
                  ))}
              </List>
            </TabPanel>
          )}
          <TabPanel value="vscode" className="flex flex-col gap-2" data-workbench-key-help>
            <Text color="secondary">As in VS Code, in the focused pane or popup.</Text>
            <List divided aria-label={TAB_LABELS.vscode}>
              {workbenchKeys()
                // Quick open is the native editor's.
                .filter(
                  ({ action }) =>
                    actionAvailable(action, config ?? null) &&
                    (action !== 'editor-quick-open' || (config?.editor ?? 'native') === 'native'),
                )
                .map(({ action, key, terminal }) => (
                  <ListRow
                    key={action}
                    title={
                      (action === OPEN_SETTINGS ? 'Settings' : actionLabel(action, config?.popups)) +
                      (terminal ? ' (in a terminal)' : '')
                    }
                    meta={<KeyCap keys={cmKeyCap(key)} />}
                  />
                ))}
            </List>
          </TabPanel>
          {config && (
            <TabPanel value="editor" className="flex flex-col gap-2" data-editor-key-help>
              <Text color="secondary">
                {config.vim_mode ? 'In the native editor. Vim mode is on.' : 'In the native editor. Vim mode is off.'}
              </Text>
              <List divided aria-label={TAB_LABELS.editor}>
                {editorKeyRows(config).map((row, i) => (
                  <ListRow key={i} title={row.label} meta={<EditorKeys keys={row.keys} />} />
                ))}
              </List>
            </TabPanel>
          )}
          {(['windows', 'pages'] as const).map((id) => (
            <TabPanel key={id} value={id} className="flex flex-col gap-4" data-view-key-help={id}>
              <ViewKeys view={id} config={config} />
            </TabPanel>
          ))}
        </DialogBody>
      </Tabs>
    </Dialog>
  );
}
