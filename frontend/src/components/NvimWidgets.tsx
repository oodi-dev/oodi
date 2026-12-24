import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { X } from 'lucide-react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ProgressCard } from './ProgressCard';
import { floatFrameZ, type FloatFrame, type NvimGrid } from '../lib/nvimGrid';
import type {
  Chunk,
  Cmdline,
  KindIcons,
  Message,
  MessageLevel,
  OutputPanel,
  Popupmenu,
  SignatureHelp,
  WidgetState,
} from '../lib/nvimWidgets';
import { IconButton } from '../ui/Button';
import { Card } from '../ui/Card';
import { Caret } from '../ui/Caret';
import { cn } from '../ui/cn';
import { CodeBlock } from '../ui/Code';
import { Prose } from '../ui/Document';
import { List, ListRow } from '../ui/ListRow';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';
import { Token } from '../ui/Token';

const FIRSTC_LABELS: Record<string, string> = {
  '/': 'Search',
  '?': 'Search back',
  '=': 'Expression',
  '>': 'Debug',
  '@': 'Input',
};

interface Props {
  state: WidgetState;
  grid: NvimGrid;
  onSelect: (index: number) => void;
  onDismissPanel: () => void;
  /** Called when the earliest toast or finished progress card expires. */
  onExpire: () => void;
  /** 'pumblend', 0–100. */
  pumblend: number;
}

/** Gap kept above the bottom row (the statusline, since `ext_messages` sets 'cmdheight' to 0). */
const STATUSLINE_GAP = 8;

/** Externalized Neovim cmdline and popupmenu, drawn over the grid. */
export function NvimWidgets({ state, grid, onSelect, onDismissPanel, onExpire, pumblend }: Props) {
  const { cmdline, block, popupmenu, signature, messages, progress, panel, showmode, showcmd, ruler, kindIcons } =
    state;
  const cmdlineMenu = popupmenu?.grid === -1 && cmdline ? popupmenu : null;
  const gridMenu = popupmenu && popupmenu.grid !== -1 ? popupmenu : null;
  const [menuSide, setMenuSide] = useState<'above' | 'below'>('below');
  // The canvas can extend below the last row, so anchor to the bottom row itself.
  const bottom = `calc(100% - ${grid.cellRect(grid.rows - 1, 0).top - STATUSLINE_GAP}px)`;

  useEffect(() => {
    const times = [...messages, ...progress].map((item) => item.expires);
    if (!times.length) return;
    const id = window.setTimeout(onExpire, Math.max(0, Math.min(...times) - Date.now()) + 16);
    return () => window.clearTimeout(id);
  }, [messages, progress, onExpire]);

  return (
    <>
      {(messages.length > 0 || progress.length > 0) && (
        <div
          className="pointer-events-none absolute inset-x-2 top-2 z-40 flex flex-col items-end gap-1"
          onMouseDown={(e) => e.preventDefault()}
        >
          {progress.map((p) => (
            <ProgressCard key={p.id} progress={p} />
          ))}
          {messages.map((m) => (
            <MessageCard key={m.key} message={m} grid={grid} />
          ))}
        </div>
      )}
      {(showmode.length > 0 || showcmd.length > 0 || ruler.length > 0) && (
        <div className="pointer-events-none absolute right-2 z-40 flex gap-1" style={{ bottom }}>
          {showmode.length > 0 && <Token color="orange">{chunkText(showmode)}</Token>}
          {showcmd.length > 0 && <Token>{chunkText(showcmd)}</Token>}
          {ruler.length > 0 && <Token>{chunkText(ruler)}</Token>}
        </div>
      )}
      {gridMenu && (
        <GridPopupmenu
          menu={gridMenu}
          grid={grid}
          kindIcons={kindIcons}
          onSelect={onSelect}
          blend={pumblend}
          side={menuSide}
          onPlacement={setMenuSide}
        />
      )}
      {signature && !cmdline && (
        <SignatureCard signature={signature} grid={grid} menuSide={gridMenu ? menuSide : null} />
      )}
      {(cmdline || panel) && (
        // Bottom-left, just above the statusline: output panel, then cmdline completion, then the cmdline.
        <div
          className="pointer-events-none absolute inset-x-0 z-40 flex flex-col items-start gap-1 px-2"
          style={{ bottom }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {panel && <PanelCard panel={panel} grid={grid} onDismiss={onDismissPanel} />}
          {cmdlineMenu && (
            <Card elevation="md" glass={pumblend} className="pointer-events-auto w-full max-w-3xl p-0.5">
              <MenuList menu={cmdlineMenu} kindIcons={kindIcons} onSelect={onSelect} />
            </Card>
          )}
          {cmdline && <CmdlineCard cmdline={cmdline} block={block} grid={grid} />}
        </div>
      )}
    </>
  );
}

const chunkText = (chunks: Chunk[]) => chunks.map((c) => c.text).join('');

const DOTS = { error: 'error', warning: 'attention', info: 'info' } as const satisfies Record<MessageLevel, string>;

/** Centered on the first line. */
const LevelDot = ({ level }: { level: MessageLevel }) => (
  <span className="flex h-lh shrink-0 items-center">
    <StateDot shape={DOTS[level]} label={level} />
  </span>
);

/** A short Neovim message (echo, `vim.notify`, errors, search count, …). */
function MessageCard({ message, grid }: { message: Message; grid: NvimGrid }) {
  return (
    <Card elevation="md" className="pointer-events-auto flex max-w-lg items-start gap-2 p-2">
      <LevelDot level={message.level} />
      <Text variant="code" className="min-w-0 wrap-anywhere whitespace-pre-wrap">
        <Chunks chunks={message.content} grid={grid} />
      </Text>
    </Card>
  );
}

/** Multi-line output; the next normal-mode key or the close button dismisses it. */
function PanelCard({ panel, grid, onDismiss }: { panel: OutputPanel; grid: NvimGrid; onDismiss: () => void }) {
  return (
    <Card elevation="lg" className="pointer-events-auto flex w-full flex-col gap-1 p-2">
      <div className="flex items-center gap-2">
        <Text weight="semibold" className="min-w-0 flex-1 wrap-anywhere">
          {panel.title}
        </Text>
        <Text variant="supporting">Any key to dismiss</Text>
        <IconButton label="Dismiss output" icon={<X />} size="sm" onClick={onDismiss} />
      </div>
      <div className="flex max-h-80 flex-col overflow-y-auto">
        {panel.lines.map((line, i) => (
          <div key={i} className="flex items-start gap-2">
            {line.level !== 'info' && <LevelDot level={line.level} />}
            <Text as="div" variant="code" className="min-w-0 wrap-anywhere whitespace-pre-wrap">
              <Chunks chunks={line.content} grid={grid} />
            </Text>
          </div>
        ))}
      </div>
    </Card>
  );
}

/** [start, end) of the active parameter within the signature label. */
function paramRange(label: string, param: SignatureHelp['param']): [number, number] {
  if (Array.isArray(param)) return param;
  const start = param ? label.indexOf(param) : -1;
  return start < 0 || !param ? [0, 0] : [start, start + param.length];
}

/** Room the signature card needs before it prefers going above the cursor. */
const SIGNATURE_MIN_ABOVE = 160;

/** LSP signature help next to the cursor, on the side the completion menu isn't on. */
function SignatureCard({
  signature,
  grid,
  menuSide,
}: {
  signature: SignatureHelp;
  grid: NvimGrid;
  menuSide: 'above' | 'below' | null;
}) {
  const anchor = grid.cellRect(signature.row, signature.col);
  const spaceAbove = anchor.top;
  const spaceBelow = grid.cellRect(grid.rows, 0).top - anchor.top - anchor.height;
  const placeBelow = menuSide ? menuSide === 'above' : spaceAbove < SIGNATURE_MIN_ABOVE && spaceBelow > spaceAbove;
  const { label } = signature;
  const [start, end] = paramRange(label, signature.param);
  return (
    <Card
      elevation="md"
      className="absolute z-40 flex max-w-[min(var(--container-2xl),90%)] flex-col gap-1 overflow-y-auto p-2"
      onMouseDown={(e) => e.preventDefault()}
      style={
        placeBelow
          ? { left: anchor.left, top: anchor.top + anchor.height, maxHeight: spaceBelow }
          : { left: anchor.left, bottom: `calc(100% - ${anchor.top}px)`, maxHeight: spaceAbove }
      }
    >
      <div className="flex items-center gap-2">
        <Text variant="code" className="min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap">
          {label.slice(0, start)}
          <Text variant="code" weight="bold" color="accent">
            {label.slice(start, end)}
          </Text>
          {label.slice(end)}
        </Text>
        {signature.count > 1 && <Token>{`${signature.index}/${signature.count}`}</Token>}
      </div>
      {signature.param_doc && <Markdown text={signature.param_doc} className="max-h-40 overflow-y-auto" />}
      {signature.doc && <Markdown text={signature.doc} className="max-h-40 overflow-y-auto" />}
    </Card>
  );
}

/** Space between a float's content and its frame. */
const FRAME_PAD = 6;
/** Height of the title strip, in place of a border's top row. */
const TITLE_HEIGHT = 22;

/**
 * Frames behind Neovim's floating windows (hover, diagnostics, plugin windows). The
 * float's canvas draws on top; its NormalFloat background is transparent so the
 * card shows through, and Neovim's own border is cropped in favor of the card's.
 */
export function NvimFloatFrames({
  floats,
  titles,
  grid,
}: {
  floats: FloatFrame[];
  titles: Record<number, string>;
  grid: NvimGrid;
}) {
  // Floats can touch the edges; keep their frames on screen.
  const bounds = grid.cellRect(grid.rows, grid.cols);
  return floats.map((f) => {
    const title = f.border ? titles[f.grid] : '';
    const left = Math.max(0, f.left - FRAME_PAD);
    const top = Math.max(0, f.top - FRAME_PAD - (title ? TITLE_HEIGHT : 0));
    const right = Math.min(bounds.left, f.left + f.width + FRAME_PAD);
    const bottom = Math.min(bounds.top, f.top + f.height + FRAME_PAD);
    return (
      <Card
        key={f.grid}
        data-nvim-float={f.grid}
        data-focused={f.focused || undefined}
        elevation="md"
        focused={f.focused}
        glass={f.blend}
        className="pointer-events-none absolute"
        style={{
          left,
          top,
          width: right - left,
          height: bottom - top,
          zIndex: floatFrameZ(f.order),
        }}
      >
        {title && (
          <div className="flex items-center px-2" style={{ height: TITLE_HEIGHT }}>
            <Text variant="supporting" color="primary" weight="semibold" lines={1}>
              {title}
            </Text>
          </div>
        )}
      </Card>
    );
  });
}

/** Documentation from a language server. */
function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <Prose dense wrapCode className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={DOC_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </Prose>
  );
}

/** Fenced code in it, highlighted by its fence's language. */
function DocCodeBlock({ node, children, ...props }: ComponentProps<'pre'> & ExtraProps) {
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code') return <pre {...props}>{children}</pre>;
  const classes = code.properties.className;
  const fence = Array.isArray(classes) ? classes.map(String).find((c) => c.startsWith('language-')) : undefined;
  const text = code.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
  return (
    <CodeBlock
      code={text}
      language={fence?.slice('language-'.length)}
      size="sm"
      wrap
      copy={false}
      glass
      className="not-prose my-2"
    />
  );
}

const DOC_COMPONENTS: Components = { pre: DocCodeBlock };

function CmdlineCard({ cmdline, block, grid }: { cmdline: Cmdline; block: Chunk[][]; grid: NvimGrid }) {
  const label = FIRSTC_LABELS[cmdline.firstc] ?? (cmdline.prompt ? 'Input' : null);
  return (
    <Card elevation="lg" className="pointer-events-auto flex w-full max-w-3xl flex-col gap-1 p-2">
      {block.map((line, i) => (
        <Text key={i} as="div" variant="code" color="secondary" className="whitespace-pre">
          <Chunks chunks={line} grid={grid} />
        </Text>
      ))}
      <div className="flex items-center gap-2">
        {label && <Token color="blue">{label}</Token>}
        <Text as="div" variant="code" className="min-w-0 flex-1 overflow-hidden whitespace-pre">
          {cmdline.firstc === ':' && ':'}
          {cmdline.prompt}
          {' '.repeat(cmdline.indent)}
          <CmdlineText cmdline={cmdline} grid={grid} />
        </Text>
      </div>
    </Card>
  );
}

/** Content with the cursor (and any pending special char) spliced in at `pos`. */
function CmdlineText({ cmdline, grid }: { cmdline: Cmdline; grid: NvimGrid }) {
  const before: Chunk[] = [];
  const after: Chunk[] = [];
  let offset = 0;
  for (const chunk of cmdline.content) {
    const split = Math.min(Math.max(cmdline.pos - offset, 0), chunk.text.length);
    if (split > 0) before.push({ attr: chunk.attr, text: chunk.text.slice(0, split) });
    if (split < chunk.text.length) after.push({ attr: chunk.attr, text: chunk.text.slice(split) });
    offset += chunk.text.length;
  }
  const special = cmdline.special;
  if (special && !special.shift && after.length) {
    // Overwrite the character under the cursor.
    const [first, ...rest] = after;
    const chars = [...first.text];
    after.splice(0, after.length, ...(chars.length > 1 ? [{ ...first, text: chars.slice(1).join('') }] : []), ...rest);
  }
  return (
    <>
      <Chunks chunks={before} grid={grid} />
      {special ? (
        <Text variant="code" color="accent">
          {special.c}
        </Text>
      ) : (
        <Caret />
      )}
      <Chunks chunks={after} grid={grid} />
    </>
  );
}

function Chunks({ chunks, grid }: { chunks: Chunk[]; grid: NvimGrid }): ReactNode {
  return chunks.map((chunk, i) => {
    const s = grid.attrStyle(chunk.attr);
    if (!s.color && !s.background && !s.bold && !s.italic) return chunk.text;
    return (
      <Text
        key={i}
        variant="code"
        weight={s.bold ? 'bold' : undefined}
        // Highlight colors come from the user's Neovim colorscheme.
        style={{ color: s.color, background: s.background, fontStyle: s.italic ? 'italic' : undefined }}
      >
        {chunk.text}
      </Text>
    );
  });
}

/** A completion kind glyph (Nerd Font, via mini.icons) in its highlight color. */
function KindIcon({ icon, color, hidden }: { icon: string; color: string | null; hidden?: boolean }) {
  return (
    // Colors come from the user's colorscheme.
    <Text variant="code" aria-hidden className={cn(hidden && 'invisible')} style={color ? { color } : undefined}>
      {icon}
    </Text>
  );
}

/** Screen cell the popupmenu is anchored to. */
const menuCell = (menu: Popupmenu, grid: NvimGrid) => grid.screenCell(menu.grid, menu.row, menu.col);

/** Insert-mode completion menu, anchored at the completed word. */
function GridPopupmenu({
  menu,
  grid,
  kindIcons,
  onSelect,
  blend,
  side,
  onPlacement,
}: {
  menu: Popupmenu;
  grid: NvimGrid;
  kindIcons: KindIcons;
  onSelect: (i: number) => void;
  blend: number;
  side: 'above' | 'below';
  onPlacement: (side: 'above' | 'below') => void;
}) {
  const anchor = grid.cellRect(...menuCell(menu, grid));
  const info = menu.items[menu.selected]?.info;
  const popupRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const infoRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = popupRef.current!;
    const surface = popup.offsetParent as HTMLElement | null;
    if (!surface) return;
    const position = () => {
      const cards = [menuRef.current, infoRef.current].filter((card): card is HTMLDivElement => card !== null);
      // Measure without the previous space limit so growing menus can flip.
      for (const card of cards) card.style.maxHeight = '';
      const limits = cards.map((card) => parseFloat(getComputedStyle(card).maxHeight) || Infinity);
      const top = Math.max(0, Math.min(anchor.top, surface.clientHeight));
      const bottom = Math.max(0, Math.min(anchor.top + anchor.height, surface.clientHeight));
      const below = surface.clientHeight - bottom;
      const above = popup.offsetHeight > below && top > below;
      const available = above ? top : below;
      cards.forEach((card, i) => {
        card.style.maxHeight = `${Math.min(available, limits[i])}px`;
      });
      popup.style.top = above ? '' : `${bottom}px`;
      popup.style.bottom = above ? `${surface.clientHeight - top}px` : '';
      popup.style.left = `${Math.max(0, Math.min(anchor.left, surface.clientWidth - popup.offsetWidth))}px`;
      onPlacement(above ? 'above' : 'below');
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [anchor.left, anchor.top, anchor.height, menu.items, info, onPlacement]);
  return (
    <div
      ref={popupRef}
      className={cn('absolute z-40 flex w-max max-w-full gap-1', side === 'above' ? 'items-end' : 'items-start')}
      onMouseDown={(e) => e.preventDefault()}
    >
      <Card
        ref={menuRef}
        data-nvim-menu
        elevation="md"
        glass={blend}
        className="flex min-h-0 max-w-lg flex-col overflow-hidden p-0.5"
      >
        <MenuList menu={menu} kindIcons={kindIcons} onSelect={onSelect} />
      </Card>
      {info && (
        <Card
          ref={infoRef}
          data-nvim-info
          elevation="md"
          glass={blend}
          className="max-h-80 max-w-lg overflow-y-auto p-2"
        >
          <Markdown text={info} />
        </Card>
      )}
    </div>
  );
}

function MenuList({
  menu,
  kindIcons,
  onSelect,
}: {
  menu: Popupmenu;
  kindIcons: KindIcons;
  onSelect: (i: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const placeholder = menu.items.map((item) => kindIcons[item.kind]?.icon).find(Boolean);
  useLayoutEffect(() => {
    const scroll = scrollRef.current!;
    const revealSelection = () => {
      const item = scroll.querySelector('[aria-current="true"]');
      if (!item) return;
      const bounds = scroll.getBoundingClientRect();
      const selected = item.getBoundingClientRect();
      if (selected.top < bounds.top) scroll.scrollTop += selected.top - bounds.top;
      else if (selected.bottom > bounds.bottom) scroll.scrollTop += selected.bottom - bounds.bottom;
    };
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [menu.selected, menu.items]);
  return (
    <div ref={scrollRef} className="relative max-h-80 min-h-0 overflow-y-auto">
      <List aria-label="Completions">
        {menu.items.map((item, i) => (
          <ListRow
            key={i}
            dense
            selected={i === menu.selected}
            onClick={() => onSelect(i)}
            media={
              kindIcons[item.kind] ? (
                <KindIcon {...kindIcons[item.kind]} />
              ) : (
                // Keep labels aligned with items that have an icon.
                placeholder && <KindIcon icon={placeholder} color={null} hidden />
              )
            }
            title={
              // A long signature gives way to the word.
              <span className="flex items-center gap-2">
                <Text variant="code" className="max-w-full min-w-0 grow truncate">
                  {item.word}
                </Text>
                {item.menu && (
                  <Text variant="supporting" lines={1} className="shrink-[999]">
                    {item.menu}
                  </Text>
                )}
              </span>
            }
            // On phones the icon says it, so that the word has room.
            meta={item.kind && <Token className={cn(kindIcons[item.kind] && 'max-md:sr-only')}>{item.kind}</Token>}
          />
        ))}
      </List>
    </div>
  );
}
