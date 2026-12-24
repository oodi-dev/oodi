import type { ReactNode } from 'react';

/** Compact Markdown in a message or report. Leave code blocks and KaTeX to their renderers. */
export function MarkdownBody({ children }: { children: ReactNode }) {
  return (
    <div
      className="relative min-w-0 wrap-anywhere type-body text-primary
        [&_h1]:type-heading-3 [&_h2]:type-heading-4 [&_h3]:type-heading-5
        [&_h4]:type-heading-6 [&_h5]:type-heading-6 [&_h6]:type-heading-6
        [&_strong]:font-semibold [&_em]:italic [&_del]:line-through
        [&_.task-list-item]:list-none [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:ps-5 [&_ol]:ps-5
        [&_blockquote]:border-s-2 [&_blockquote]:border-border-strong [&_blockquote]:ps-3
        [&_hr]:border-border [&_table]:border-collapse [&_table]:type-supporting [&_table]:wrap-normal
        [&_th]:min-w-24 [&_td]:min-w-24 [&_th]:max-w-72 [&_td]:max-w-72 [&_th]:wrap-break-word [&_td]:wrap-break-word
        [&_th]:font-semibold [&_th]:border [&_td]:border [&_th]:border-border [&_td]:border-border
        [&_th]:px-2 [&_td]:px-2 [&_th]:py-1 [&_td]:py-1
        [&>*+*]:mt-2 [&_li+li]:mt-1 [&_li>*+*]:mt-2 [&_blockquote>*+*]:mt-1"
    >
      {children}
    </div>
  );
}
