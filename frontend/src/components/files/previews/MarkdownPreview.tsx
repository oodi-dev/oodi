import { Prose } from '@/ui/Document';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useFileStore } from '@/state/fileStore';

export function MarkdownPreview() {
  const fileContent = useFileStore((s) => s.fileContent);
  const wrapLines = useFileStore((s) => s.wrapLines);
  if (!fileContent) return null;

  return (
    <Prose wrapCode={wrapLines}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{fileContent.content}</ReactMarkdown>
    </Prose>
  );
}
