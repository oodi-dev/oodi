import { ImageIcon } from 'lucide-react';
import { createContext, useContext, useId, useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { chatMath } from '../lib/chat/remarkMath';
import { loadedRenderTex, loadRenderTex, type RenderTex } from '../lib/katexLoad';
import { Code, CodeBlock } from '../ui/Code';
import { Link } from '../ui/Link';
import { MarkdownBody } from '../ui/MarkdownBody';
import { ScrollArea } from '../ui/ScrollArea';

const InLink = createContext(false);
const TaskLabel = createContext<string | undefined>(undefined);

const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <Link href={href} bare>
        <InLink value>{children}</InLink>
      </Link>
    ) : (
      <>{children}</>
    ),
  // Never fetch an image or nest a link inside another link.
  img: function Image({ src, alt }) {
    const label = (
      <>
        <ImageIcon aria-hidden className="inline size-3.5" /> {alt || 'Image'}
      </>
    );
    return useContext(InLink) || !src || typeof src !== 'string' ? (
      label
    ) : (
      <Link href={src} bare>
        {label}
      </Link>
    );
  },
  li: function Item({ className, children }) {
    const id = useId();
    return className === 'task-list-item' ? (
      <li id={id} className={className}>
        <TaskLabel value={id}>{children}</TaskLabel>
      </li>
    ) : (
      <li>{children}</li>
    );
  },
  input: function Task({ checked }) {
    return <input type="checkbox" aria-labelledby={useContext(TaskLabel)} checked={checked} disabled />;
  },
  table: ({ children }) => (
    <ScrollArea axis="x" label="Table">
      <table>{children}</table>
    </ScrollArea>
  ),
  code: ({ children }) => <Code>{children}</Code>,
  pre: ({ node }) => {
    const code = node?.children[0];
    if (code?.type !== 'element') return null;
    const content = code.children[0];
    const fence = String(code.properties.className ?? '').replace(/^language-/, '');
    const diff = fence === 'diff' || fence.startsWith('diff-');
    const language = diff ? fence.slice(5) : fence;
    const title = diff
      ? language
        ? language + ' diff'
        : 'diff'
      : language && language !== 'plaintext'
        ? language
        : undefined;
    return (
      <CodeBlock
        code={content?.type === 'text' ? content.value : ''}
        language={language}
        title={title}
        diff={diff}
        wrap
        collapsible
        copyLabel="Copy code"
      />
    );
  },
};

const withMath: Components = {
  ...components,
  span: ({ node, children }) => {
    const value = node?.properties['data-tex'];
    if (typeof value !== 'string') return <>{children}</>;
    return <ChatMath value={value} source={String(children)} block={node?.properties['data-display'] === 'block'} />;
  },
};

// Raw HTML stays text. Keep react-markdown's URL filtering for links and images.
export function AgentMarkdown({
  text,
  math = false,
  streaming = false,
}: {
  text: string;
  math?: boolean;
  streaming?: boolean;
}) {
  return (
    <MarkdownBody>
      <ReactMarkdown
        remarkPlugins={math ? [remarkGfm, remarkMath, chatMath] : [remarkGfm]}
        components={math ? withMath : components}
      >
        {streaming ? text.replace(/\n`{1,2}$/, '') : text}
      </ReactMarkdown>
    </MarkdownBody>
  );
}

/** KaTeX once loaded; the source until then, or if KaTeX rejects it. */
function ChatMath({ source, value, block }: { source: string; value: string; block: boolean }) {
  const [render, setRender] = useState<RenderTex | null>(loadedRenderTex);
  useEffect(() => {
    if (render) return;
    let live = true;
    // A failure is reported by useMathLoad, which turns math off.
    loadRenderTex().then(
      (r) => live && setRender(() => r),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [render]);
  const html = useMemo(() => render?.(value, block) ?? null, [render, value, block]);
  if (html === null) return block ? <span className="block whitespace-pre-wrap">{source}</span> : source;
  // KaTeX's HTML, rendered with trust: false, needs raw elements.
  return block ? (
    <span className="block overflow-x-auto overflow-y-hidden" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    // A formula too wide for the message scrolls within it. inline-flex keeps
    // the text baseline (a scrolling inline-block loses it); the padding,
    // offset by margins, leaves room for ink outside KaTeX's boxes, like an
    // italic f's overhang, which the scroll container would clip.
    <span
      className="-mx-1.5 -my-1 inline-flex max-w-full overflow-x-auto overflow-y-hidden px-1.5 py-1"
      data-chat-math-inline
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
