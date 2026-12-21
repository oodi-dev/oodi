import { useLayoutEffect, useRef, useState } from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { dialogSize } from '../lib/dialogSize';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { List, ListItem } from '@astryxdesign/core/List';
import { Layout, LayoutContent, LayoutHeader, HStack, VStack, Section } from '@astryxdesign/core/Layout';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import type { Bind, ClientConfig, KeyView } from '../state/types';
import { viewBinds } from '../lib/viewKeys';
import { getPrefix, getSmoothScrollDuration, getVscodeKeys } from '../state/configDefaults';
import { KeyCap } from './KeyHint';
import { EditorKeys } from './EditorKeys';
import { actionLabel } from '../lib/actionLabel';
import { actionAvailable } from '../lib/actionAvailable';
import { EDITOR_COMMANDS } from '../lib/nativeEditor/registry';
import { cmKeyCap, editorKeyRows } from '../lib/nativeEditor/keyHelp';
import { OPEN_SETTINGS, workbenchKeys } from '../lib/workbenchKeys';
import { smoothScrollBy } from '../lib/smoothScroll';
import { cycleTabs, enterTabPanel } from '../lib/tabKeys';

/** The Agents view's page actions. */
const AGENTS_PAGES = [
  'agents-needs-you',
  'agents-epics',
  'agents-tasks',
  'agents-workspaces',
  'agents-sessions',
  'agents-live',
  'agents-usage',
];

/** Ordered keybinding-help sections, each matching a set of action names. */
export const KEY_SECTIONS: { title: string; actions: string[] }[] = [
  {
    title: 'Navigation',
    actions: ['agents', 'panes', ...AGENTS_PAGES],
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
    actions: [
      'choose-session',
      'new-session',
      'rename-session',
      'kill-session',
      'next-session',
      'prev-session',
      'last-session',
    ],
  },
  {
    title: 'General',
    actions: [
      'command-palette',
      'list-keys',
      'toggle-key-overlay',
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
 * A view's sections: its own actions first, then the shared ones. The Agents
 * view's pages are shared actions, but its own keys, so they're listed as its.
 */
function viewSections(
  view: KeyView,
  binds: Bind[],
  config: ClientConfig | null,
): { own: KeySection[]; shared: KeySection[] } {
  const shared = new Set(config?.shared_actions ?? []);
  const isOwn = (action: string) => !shared.has(action) || (view === 'agents' && AGENTS_PAGES.includes(action));
  const sections =
    view === 'agents'
      ? [
          { title: 'Pages', actions: AGENTS_PAGES },
          ...KEY_SECTIONS.map((section) =>
            section.title === 'Navigation'
              ? { ...section, actions: section.actions.filter((action) => !AGENTS_PAGES.includes(action)) }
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
  panes: 'Windows',
  agents: 'Pages',
  root: 'No prefix',
  vscode: 'Shortcuts',
  editor: 'Editor',
};

const VIEW_NAMES: Record<KeyView, string> = { panes: 'In windows', agents: 'On pages' };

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
  return (
    <Section variant="transparent" data-key-section={section.title}>
      <Heading level={4}>{section.title}</Heading>
      <List density="compact" hasDividers>
        {sectionBinds(section.actions, binds).map(({ action, keys }) => (
          <ListItem
            key={action}
            label={actionLabel(action, config?.popups)}
            endContent={
              <HStack gap={1}>
                {keys.map((key) => (
                  <KeyCap key={key} keys={key} />
                ))}
              </HStack>
            }
          />
        ))}
      </List>
    </Section>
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
        <VStack gap={0} data-key-group="own">
          <Heading level={3}>{VIEW_NAMES[view]}</Heading>
          {own.map((section) => (
            <KeySectionList key={section.title} section={section} binds={binds} config={config} />
          ))}
        </VStack>
      ) : null}
      {shared.length ? (
        <VStack gap={0} data-key-group="shared">
          <Heading level={3}>Shared actions</Heading>
          <Text color="secondary">Actions of windows and pages. Each tab shows the keys they have there.</Text>
          {shared.map((section) => (
            <KeySectionList key={section.title} section={section} binds={binds} config={config} />
          ))}
        </VStack>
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
    view === 'agents' ? 'panes' : 'agents',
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
  const changeOpen = (open: boolean) => {
    if (!open) onClose();
  };
  const panel = (id: KeysTab) => ({ id: `keys-${id}`, role: 'tabpanel', 'aria-label': TAB_LABELS[id] });
  return (
    <Dialog
      ref={dialogRef}
      isOpen
      onOpenChange={changeOpen}
      // A fixed height, so switching tabs doesn't resize the dialog.
      {...dialogSize('L', { fixed: true })}
      // Clicking text keeps focus here, so Tab still reaches the handler.
      tabIndex={-1}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (cycleTabs(event, tabs, shown, setTab) || enterTabPanel(event)) return;
        const direction = !event.ctrlKey ? 0 : event.key === 'd' ? 1 : event.key === 'u' ? -1 : 0;
        const viewport = keysRef.current;
        if (direction && viewport) {
          event.preventDefault();
          smoothScrollBy(viewport, direction * (viewport.clientHeight / 2), getSmoothScrollDuration(config));
        }
      }}
    >
      <Layout
        header={<DialogHeader title={title} hasDivider={false} onOpenChange={changeOpen} />}
        content={
          <Layout
            header={
              <LayoutHeader paddingBlockEnd={0}>
                <TabList
                  value={shown}
                  onChange={(value) => setTab(value as KeysTab)}
                  role="tablist"
                  hasDivider
                  isFullBleed
                >
                  {tabs.map((id) => (
                    <Tab key={id} value={id} label={TAB_LABELS[id]} panelId={`keys-${id}`} />
                  ))}
                </TabList>
              </LayoutHeader>
            }
            content={
              // Keyed so each panel starts at the top.
              <LayoutContent key={shown} ref={keysRef} padding={4}>
                {shown === 'root' && config ? (
                  <VStack gap={2} {...panel('root')} data-root-key-help>
                    <Text color="secondary">
                      Without the prefix, from config.toml's [root-keys], while a terminal or popup has focus.
                    </Text>
                    <List density="compact" hasDividers>
                      {config.root_binds
                        .filter(({ action }) => actionAvailable(action, config))
                        .map(({ action, key }) => (
                          <ListItem
                            key={action}
                            label={actionLabel(action, config.popups)}
                            endContent={<KeyCap keys={key} />}
                          />
                        ))}
                    </List>
                  </VStack>
                ) : shown === 'vscode' ? (
                  <VStack gap={2} {...panel('vscode')} data-workbench-key-help>
                    <Text color="secondary">As in VS Code, in the focused pane or popup.</Text>
                    <List density="compact" hasDividers>
                      {workbenchKeys()
                        // Quick open is the native editor's.
                        .filter(
                          ({ action }) =>
                            actionAvailable(action, config ?? null) &&
                            (action !== 'editor-quick-open' || (config?.editor ?? 'native') === 'native'),
                        )
                        .map(({ action, key, terminal }) => (
                          <ListItem
                            key={action}
                            label={
                              (action === OPEN_SETTINGS ? 'Settings' : actionLabel(action, config?.popups)) +
                              (terminal ? ' (in a terminal)' : '')
                            }
                            endContent={<KeyCap keys={cmKeyCap(key)} />}
                          />
                        ))}
                    </List>
                  </VStack>
                ) : shown === 'editor' && config ? (
                  <VStack gap={2} {...panel('editor')} data-editor-key-help>
                    <Text color="secondary">
                      {config.vim_mode
                        ? 'In the native editor. Vim mode is on.'
                        : 'In the native editor. Vim mode is off.'}
                    </Text>
                    <List density="compact" hasDividers>
                      {editorKeyRows(config).map((row, i) => (
                        <ListItem key={i} label={row.label} endContent={<EditorKeys keys={row.keys} />} />
                      ))}
                    </List>
                  </VStack>
                ) : (
                  <VStack gap={4} {...panel(shown as KeyView)} data-view-key-help={shown}>
                    <ViewKeys view={shown as KeyView} config={config} />
                  </VStack>
                )}
              </LayoutContent>
            }
          />
        }
      />
    </Dialog>
  );
}
