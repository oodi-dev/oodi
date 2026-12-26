import { ChevronRight } from 'lucide-react';
import { memo, useId, useState, useMemo, type ComponentProps } from 'react';
import { Light as SyntaxHighlighter } from 'react-syntax-highlighter';
import { BLENDED_BODY } from '../lib/popupGlass';
import { buildSyntaxStyle, syntaxLanguage } from '../lib/syntax';
import { cn } from './cn';
import { CopyButton } from './CopyButton';
import { ScrollArea } from './ScrollArea';
import { Text } from './Text';

/** A command, key, or value in a sentence. An identifier alone is `Text` with `mono`. */
export function Code({ className, ...props }: ComponentProps<'code'>) {
  return (
    <code
      className={cn('btm-mono rounded-sm bg-neutral box-decoration-clone px-1 wrap-anywhere', className)}
      {...props}
    />
  );
}

/** `lib/syntax.ts` decides what gets which color. These tokens of the same palette also read on every surface. */
const SYNTAX = {
  ...buildSyntaxStyle({
    background: 'var(--color-background-body)',
    foreground: 'var(--color-text-primary)',
    brightBlack: 'var(--color-text-secondary)',
    red: 'var(--color-text-red)',
    brightRed: 'var(--color-text-orange)',
    yellow: 'var(--color-text-yellow)',
    green: 'var(--color-text-green)',
    cyan: 'var(--color-text-cyan)',
    blue: 'var(--color-text-blue)',
    magenta: 'var(--color-text-pink)',
    brightMagenta: 'var(--color-text-purple)',
  }),
  // The block's own.
  hljs: {},
};

/** Longer code stays plain, as highlighting it would block the page. */
const MAX_HIGHLIGHTED = 100_000;

const LINES = { '+': 'bg-green-subtle text-green-vivid', '-': 'bg-red-subtle text-red-vivid', ' ': '' };

/** Each line starts with `+`, `-`, or a space. */
function Diff({ code }: { code: string }) {
  return code.split('\n').map((line, index) => {
    const look = LINES[line[0] as keyof typeof LINES] ?? '';
    return (
      <span key={index} className={cn('-mx-3 block px-3', look)}>
        {/* Keeps the height of an empty line, and copies as one. */}
        {line || '\n'}
      </span>
    );
  });
}

const Highlighted = memo(function Highlighted({
  code,
  language,
  wrap,
}: {
  code: string;
  language: string;
  wrap: boolean;
}) {
  return (
    <SyntaxHighlighter
      language={language}
      style={SYNTAX}
      PreTag="span"
      CodeTag="span"
      codeTagProps={{}}
      wrapLongLines={wrap}
    >
      {code}
    </SyntaxHighlighter>
  );
});

export interface CodeBlockProps extends Omit<ComponentProps<'div'>, 'title' | 'children'> {
  code: string;
  /** A fence's name or a file's extension. Without a known one, the code is plain. */
  language?: string;
  /** In a line above the code: its file, or its language. */
  title?: string;
  /** What it is, for screen readers, if there is no title: `Output`. */
  label?: string;
  /** Tints lines that start with `+` and `-`. It has no syntax colors. */
  diff?: boolean;
  /** Wraps long lines instead of scrolling to them. */
  wrap?: boolean;
  /** Shows a button that copies the code. */
  copy?: boolean;
  copyLabel?: string;
  /** Titled blocks of ten or more lines can be folded. */
  collapsible?: boolean;
  /** `sm` is for details, such as a tool call's. */
  size?: 'sm' | 'md';
  /** Blends as much as the `glass` card it is in. */
  glass?: boolean;
}

/** Code or output. It scrolls inside a height such as `max-h-80`. */
export function CodeBlock({
  code: given,
  language,
  title,
  label = title ?? 'Code',
  diff = false,
  wrap = false,
  copy = true,
  copyLabel,
  collapsible = false,
  size = 'md',
  glass = false,
  className,
  style,
  ...props
}: CodeBlockProps) {
  const code = useMemo(() => given.replace(/\n$/, ''), [given]);
  const known = language ? syntaxLanguage(language) : 'plaintext';
  const isPlain = known === 'plaintext' || code.length > MAX_HIGHLIGHTED;
  const id = useId();
  const canFold = collapsible && title && code.split('\n', 10).length === 10;
  const [folded, setFolded] = useState(false);
  if (!canFold && folded) setFolded(false);
  const button = copy && (
    <CopyButton
      text={code}
      label={copyLabel ?? (title ? `Copy ${title}` : 'Copy code')}
      size="sm"
      className="pointer-coarse:min-w-11"
    />
  );
  const heading = (
    <Text variant="supporting" mono lines={1} className="flex-1">
      {title}
    </Text>
  );
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-col overflow-hidden rounded-md border border-border bg-body',
        className,
      )}
      style={glass ? { ...BLENDED_BODY, ...style } : style}
      {...props}
    >
      {title !== undefined && (
        <div
          className={cn(
            'flex shrink-0 items-center gap-2 border-b border-border py-0.5 ps-3 pe-1',
            copy && 'pointer-coarse:min-h-11',
          )}
        >
          {canFold ? (
            <button
              type="button"
              aria-expanded={!folded}
              aria-controls={id}
              className="flex min-h-control-sm min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md text-start hover:veil-hover focus-ring-inset pointer-coarse:min-h-11"
              onClick={() => setFolded(!folded)}
            >
              <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-secondary', !folded && 'rotate-90')} />
              {heading}
            </button>
          ) : (
            heading
          )}
          {button}
        </div>
      )}
      <div id={id} className={cn('min-h-0 flex-1', folded ? 'hidden' : 'flex')}>
        <ScrollArea label={label} axis={wrap ? 'y' : 'both'} className="min-w-0 flex-1">
          <pre
            className={cn(
              'px-3 py-2 text-primary',
              size === 'sm' ? 'btm-mono type-supporting' : 'type-code',
              wrap ? 'wrap-anywhere whitespace-pre-wrap' : 'whitespace-pre',
            )}
          >
            <code>
              {diff ? <Diff code={code} /> : isPlain ? code : <Highlighted code={code} language={known} wrap={wrap} />}
            </code>
          </pre>
        </ScrollArea>
        {title === undefined && button && <div className="shrink-0 p-1 pointer-coarse:py-2">{button}</div>}
      </div>
    </div>
  );
}

/** Numbered source with an optional highlighted line. CodePreview scrolls to the match. */
export const NumberedCode = memo(function NumberedCode({
  code,
  language,
  wrap = false,
  targetLine,
}: {
  code: string;
  language: string;
  wrap?: boolean;
  targetLine?: number | null;
}) {
  const className = cn(
    'btm-mono rounded-md bg-body p-3 text-primary',
    wrap ? 'wrap-anywhere whitespace-pre-wrap' : 'overflow-x-auto whitespace-pre',
  );
  if (code.length > 1024 * 100)
    return (
      <pre className={className}>
        <code>{code}</code>
      </pre>
    );
  return (
    <SyntaxHighlighter
      language={language}
      style={SYNTAX}
      className={className}
      codeTagProps={wrap ? { className: 'language-' + language, style: { whiteSpace: 'pre-wrap' } } : undefined}
      showLineNumbers
      lineNumberStyle={{ color: 'var(--color-text-secondary)' }}
      wrapLines
      lineProps={(line) => ({
        'data-line': line,
        className: cn('block', line === targetLine && 'bg-accent-muted on-selected inset-ring-2 inset-ring-accent'),
      })}
    >
      {code}
    </SyntaxHighlighter>
  );
});
