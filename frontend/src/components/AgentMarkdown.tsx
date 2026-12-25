import { ImageIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { chatMarkdown, streamingMarkdown } from '../lib/chat/markdown';
import { loadedRenderTex, loadRenderTex, type RenderTex } from '../lib/katexLoad';
import { Code, CodeBlock } from '../ui/Code';
import { Link } from '../ui/Link';
import { MarkdownBody } from '../ui/MarkdownBody';
import { ScrollArea } from '../ui/ScrollArea';

const InLink = createContext(false);

/** Where a relative link leads: a page of oodi (`to`), or another address. Null leaves it as it is. */
export type ResolveLink = (href: string) => { to: string } | { href: string } | null;
const Resolve = createContext<ResolveLink | undefined>(undefined);

function MarkdownLink({ href, children }: { href: string; children: ReactNode }) {
  const at = useContext(Resolve)?.(href) ?? { href };
  return 'to' in at ? (
    <Link to={at.to}>{children}</Link>
  ) : (
    <Link href={at.href} bare>
      {children}
    </Link>
  );
}

const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <MarkdownLink href={href}>
        <InLink value>{children}</InLink>
      </MarkdownLink>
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
      <MarkdownLink href={src}>{label}</MarkdownLink>
    );
  },
  p: ({ node, children }) => {
    const first = node?.children[0];
    if (first?.type === 'element' && first.tagName === 'input')
      return (
        <p>
          <label>{children}</label>
        </p>
      );
    if (first?.type === 'text' && first.value.startsWith('$$'))
      return <p className="whitespace-pre-wrap">{children}</p>;
    return <p>{children}</p>;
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
  resolve,
}: {
  text: string;
  math?: boolean;
  streaming?: boolean;
  /** For a document with links to others beside it. */
  resolve?: ResolveLink;
}) {
  const source = streaming ? streamingMarkdown(text) : text;
  return (
    <MarkdownBody>
      <Resolve value={resolve}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, [chatMarkdown, { math, source }]]}
          components={math ? withMath : components}
        >
          {source}
        </ReactMarkdown>
      </Resolve>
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
