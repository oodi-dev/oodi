import { useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import {
  DotButton,
  DotChoice,
  DotDisplay,
  DotKey,
  DotLink,
  DotRow,
  DotText,
  DotTitle,
  DotWindows,
  useDotDisplay,
  type DotWindow,
} from '../DotDisplay';
import { labelWidth, PREFIX_TEXT } from '../dotText';
import { Heading } from '../Text';

const windows = (...names: string[]): DotWindow[] => names.map((name) => ({ id: name, name }));

const MANY = windows(
  'dev',
  'tests',
  'logs',
  'editor',
  'deploy',
  'notes',
  'db',
  'shell',
  'docs',
  'review',
  'ci',
  'scratch',
);

const STATES: DotWindow[] = [
  { id: 'a', name: 'dev', state: { shape: 'working', label: 'Agent working' } },
  { id: 'b', name: 'api', state: { shape: 'attention', label: 'Agent blocked' } },
  { id: 'c', name: 'web', zoomed: true, state: { shape: 'done', label: 'Agent done' } },
  { id: 'd', name: 'ci', state: { shape: 'error', label: 'Build failed' } },
  { id: 'e', name: 'docs', state: { shape: 'success', label: 'Tests passed' } },
];

const LONG = windows(
  'a-window-with-quite-a-long-name-that-is-cut',
  'another-window-with-a-long-name',
  'one-more-long-window-name',
  'short',
);

const LAYOUTS = [
  { value: 'list', label: 'List', icon: 'list' },
  { value: 'timeline', label: 'Timeline', icon: 'timeline' },
] as const;

function Display({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="grid min-w-0 gap-2 py-3" aria-label={label}>
      <Heading level={3}>{label}</Heading>
      <div className="border border-border">
        <DotDisplay>{children}</DotDisplay>
      </div>
    </section>
  );
}

function Page({ title, action, layouts }: { title: string; action: string; layouts?: boolean }) {
  const [layout, setLayout] = useState<'list' | 'timeline'>('list');
  return (
    <Display label={`${title} page`}>
      <DotRow side="start">
        <DotTitle>{title}</DotTitle>
      </DotRow>
      <DotRow side="end">
        <DotKey keys="ctrl+a" active={!!layouts} />
        {layouts && <DotChoice label="Tasks layout" options={LAYOUTS} value={layout} onChange={setLayout} />}
        <DotButton icon="plus" label={action} />
      </DotRow>
    </Display>
  );
}

function Session({
  name,
  items,
  links,
  prefix,
}: {
  name: string;
  items: DotWindow[];
  links: string[];
  /** What the mark of the armed prefix shows. */
  prefix?: string;
}) {
  const { cols } = useDotDisplay();
  const [current, setCurrent] = useState(items[Math.min(2, items.length - 1)].id);
  const label = { text: name, marks: ['down'] as const };
  const mark = prefix ?? '^a';
  const end = links.reduce((sum, text) => sum + labelWidth({ text }), 0);
  const key = cols - 1 - end - labelWidth({ text: mark });
  return (
    <>
      <DotRow side="start">
        <DotButton label={name} marks={label.marks} bright />
        {name === 'system' && <DotText color="teal">system</DotText>}
      </DotRow>
      <DotWindows
        label={`Windows of ${name}`}
        list={name}
        windows={items}
        value={current}
        onChange={setCurrent}
        left={3 + labelWidth(label)}
        right={key - 2}
      />
      <DotKey keys="ctrl+a" text={mark} active={!!prefix} left={key} />
      <DotRow side="end">
        {links.map((id) => (
          <DotLink key={id} to={`#${id}`} title={`Open ${id}`}>
            {id}
          </DotLink>
        ))}
      </DotRow>
    </>
  );
}

const sessions: { label: string; name: string; items: DotWindow[]; links?: string[]; prefix?: string }[] = [
  { label: 'One window', name: 'notes', items: windows('shell') },
  { label: 'Two windows', name: 'api', items: windows('dev', 'tests') },
  { label: 'Five windows', name: 'oodi', items: MANY.slice(0, 5), links: ['E44', 'T562'], prefix: PREFIX_TEXT },
  { label: 'Twelve windows', name: 'acme', items: MANY, links: ['T7'] },
  { label: 'Long names', name: 'long-names', items: LONG, prefix: '^a' },
  { label: 'States', name: 'states', items: STATES },
  { label: 'Other characters', name: 'büro', items: windows('dev', 'größe', '日本語', 'tests', 'logs') },
  {
    label: 'Long names in other characters',
    name: 'büro',
    items: windows(
      'übersicht',
      'größenänderungen',
      '日本語の長い名前',
      'änderungen-prüfen',
      'überlange-namen-für-tests',
    ),
    links: ['E44', 'T562'],
  },
];

/** The top bar's display. Move the pointer over it, and choose a window to roll the list. */
export default function DotDisplays() {
  return (
    <MemoryRouter>
      <Page title="Tasks" action="New task" layouts />
      <Page title="Epics" action="New epic" />
      {sessions.map(({ label, links = [], ...session }) => (
        <Display key={label} label={label}>
          <Session {...session} links={links} />
        </Display>
      ))}
    </MemoryRouter>
  );
}
