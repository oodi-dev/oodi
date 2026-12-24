// Neovim's widgets and an editor's menu without the programs they are for, for `surfaces-browser-test.ts`.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorMenu } from '../src/components/EditorMenu';
import { NvimFloatFrames, NvimWidgets } from '../src/components/NvimWidgets';
import { OodiTheme } from '../src/components/OodiTheme';
import type { FloatFrame, NvimGrid } from '../src/lib/nvimGrid';
import type { Chunk, WidgetState } from '../src/lib/nvimWidgets';
import { useStore } from '../src/state/store';

const CELL = { width: 8, height: 18 };
const EMPTY: WidgetState = {
  cmdline: null,
  block: [],
  popupmenu: null,
  signature: null,
  messages: [],
  progress: [],
  panel: null,
  showmode: [],
  showcmd: [],
  ruler: [],
  kindIcons: { Function: { icon: 'ƒ', color: null }, Variable: { icon: 'x', color: null } },
};
const text = (text: string): Chunk[] => [{ attr: 0, text }];
const DOCS = 'Opens a **pane** beside this one.\n\n```rust\nfn open_pane(id: PaneId) -> Result<()> {\n    todo!()\n}\n```';
const items = [
  { word: 'open_pane', kind: 'Function', menu: 'fn(PaneId) -> Result<()>', info: DOCS },
  { word: 'open_panes', kind: 'Variable', menu: 'usize', info: '' },
  {
    word: 'open_popup_over_the_pane_that_is_shown',
    kind: 'Function',
    menu: 'fn(&self, PaneId, Command, Option<Title>, Placement) -> Result<PopupId>',
    info: '',
  },
  { word: 'option', kind: '', menu: '', info: '' },
];
const cmdline = { content: text('e src/ma'), pos: 8, firstc: ':', prompt: '', indent: 0, special: null };

export type SurfaceName = 'completion' | 'signature' | 'cmdline' | 'messages' | 'floats' | 'menu';
const STATES: Partial<Record<SurfaceName, Partial<WidgetState>>> = {
  completion: { popupmenu: { items, selected: 0, row: 3, col: 4, grid: 1 } },
  signature: {
    signature: {
      label: 'fn open_pane(id: PaneId, title: &str) -> Result<()>',
      param: 'title: &str',
      param_doc: 'What the **tab** says.',
      doc: 'Opens a pane beside this one. See `close_pane`.',
      index: 1,
      count: 2,
      row: 14,
      col: 2,
    },
  },
  cmdline: {
    cmdline,
    popupmenu: { items: items.slice(0, 2).map((item) => ({ ...item, info: '' })), selected: 1, row: 0, col: 0, grid: -1 },
  },
  messages: {
    messages: (['info', 'warning', 'error'] as const).map((level, key) => ({
      key,
      id: null,
      level,
      content: text(['3 lines yanked', 'W10: Changing a readonly file', 'E492: Not an editor command: Foo\nTrace'][key]),
      expires: Infinity,
    })),
    progress: [
      { id: 'p', title: 'Indexing', text: '12/40', source: 'lua_ls', status: 'running', percent: 30, expires: Infinity },
    ],
    panel: {
      title: ':ls',
      lines: [
        { level: 'info', content: text('  1 %a   "src/main.rs"    line 1') },
        { level: 'error', content: text('E37: No write since last change') },
      ],
    },
    showmode: text('-- INSERT --'),
    showcmd: text('"a2d'),
    ruler: text('12,4'),
  },
};
const frame = (grid: number, change: Partial<FloatFrame>): FloatFrame => ({
  grid,
  win: null,
  left: 40,
  top: 80,
  width: 240,
  height: 90,
  order: grid,
  border: true,
  focused: false,
  blend: 0,
  ...change,
});
const FLOATS = [frame(1, {}), frame(2, { top: 220, focused: true }), frame(3, { top: 360, blend: 30 })];

declare global {
  interface Window {
    surfaces: { show: (what: SurfaceName | null, pumblend?: number) => void; log: string[] };
  }
}

function Fixture() {
  const [shown, setShown] = useState<{ what: SurfaceName | null; pumblend: number }>({ what: null, pumblend: 0 });
  const background = useStore((s) => s.config?.theme.background);
  const log = window.surfaces?.log ?? [];
  window.surfaces = { show: (what, pumblend = 0) => setShown({ what, pumblend }), log };
  if (!shown.what) return null;
  const grid = {
    rows: Math.floor(innerHeight / CELL.height),
    cols: Math.floor(innerWidth / CELL.width),
    cellRect: (row: number, col: number) => ({ left: col * CELL.width, top: row * CELL.height, height: CELL.height }),
    screenCell: (_grid: number, row: number, col: number) => [row, col],
    attrStyle: () => ({}),
  } as unknown as NvimGrid;
  const note = (what: string) => () => void log.push(what);
  return (
    <section
      aria-label="Surface"
      className="btm-mono"
      style={{ position: 'fixed', inset: 0, zIndex: 100, background }}
      key={shown.what}
    >
      {shown.what === 'menu' ? (
        <div style={{ position: 'absolute', right: 40, bottom: 40, display: 'flex', gap: 24 }}>
          <EditorMenu
            editor="neovim"
            shown={null}
            onToggle={note('toggle')}
            onHide={note('hide')}
            onShutDown={note('shut down')}
          />
          <EditorMenu
            editor="vscode"
            shown="native"
            onToggle={note('toggle')}
            onHide={note('hide')}
            onShutDown={note('shut down')}
          />
        </div>
      ) : shown.what === 'floats' ? (
        <NvimFloatFrames
          floats={FLOATS}
          titles={{ 1: 'Hover', 2: 'A title that is longer than its window has room for', 3: 'Blended' }}
          grid={grid}
        />
      ) : (
        <NvimWidgets
          state={{ ...EMPTY, ...STATES[shown.what] }}
          grid={grid}
          onSelect={(index) => log.push(`select ${index}`)}
          onDismissPanel={note('dismiss')}
          onExpire={() => {}}
          pumblend={shown.pumblend}
        />
      )}
    </section>
  );
}

const host = document.createElement('div');
host.id = 'surfaces-fixture';
document.body.append(host);
createRoot(host).render(
  <OodiTheme>
    <Fixture />
  </OodiTheme>,
);
