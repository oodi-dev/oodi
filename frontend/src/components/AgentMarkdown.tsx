import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { Markdown, type MarkdownComponents } from '@astryxdesign/core/Markdown';
import { ImageIcon } from 'lucide-react';

/**
 * Every link opens in a new tab without access to oodi, whatever its form
 * (Astryx does so only for lowercase `http(s)://`); images aren't loaded.
 */
export const MARKDOWN_COMPONENTS: MarkdownComponents = {
  link: ({ href, children }) => (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </Link>
  ),
  image: ({ src, alt }) => (
    <Link href={src} target="_blank" rel="noopener noreferrer">
      <HStack gap={0.5} vAlign="center" className="inline-flex">
        <Icon icon={ImageIcon} size="xsm" />
        {alt || 'Image'}
      </HStack>
    </Link>
  ),
};

// No raw HTML or remote images. Links open outside the task.
export function AgentMarkdown({
  text,
  streaming = false,
  components = MARKDOWN_COMPONENTS,
}: {
  text: string;
  streaming?: boolean;
  components?: MarkdownComponents;
}) {
  return (
    <Markdown density="compact" contentWidth="100%" isStreaming={streaming} autolink="gfm" components={components}>
      {text}
    </Markdown>
  );
}
