import { useLayoutEffect, useMemo, useRef } from 'react';
import { fileSyntaxLanguage } from '@/lib/syntax';
import { NumberedCode } from '@/ui/Code';
import { Text } from '@/ui/Text';
import { useFileStore } from '@/state/fileStore';

const MAX_LINES = 5000;

export function CodePreview({ visible }: { visible: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  const fileContent = useFileStore((s) => s.fileContent);
  const selectedFile = useFileStore((s) => s.selectedFile);
  const searchMode = useFileStore((s) => s.searchMode);
  const contentSearchResults = useFileStore((s) => s.contentSearchResults);
  const focusedIndex = useFileStore((s) => s.focusedIndex);
  const wrapLines = useFileStore((s) => s.wrapLines);

  if (!fileContent) return null;

  const language = fileSyntaxLanguage(selectedFile ?? '');

  const { text, lineTruncated } = useMemo(() => {
    const lines = fileContent.content.split('\n');
    if (lines.length > MAX_LINES) {
      return {
        text: lines.slice(0, MAX_LINES).join('\n'),
        lineTruncated: true,
      };
    }
    return { text: fileContent.content, lineTruncated: false };
  }, [fileContent.content]);

  // When in content search mode, highlight the focused result's line
  const targetLine = useMemo(() => {
    if (searchMode !== 'content') return null;
    const result = contentSearchResults[focusedIndex];
    if (!result || result.path !== selectedFile) return null;
    return result.line ?? null;
  }, [searchMode, contentSearchResults, focusedIndex, selectedFile]);

  // A narrow window can load the match while the preview is still hidden.
  useLayoutEffect(() => {
    if (!visible || targetLine == null) return;
    const scrollArea = content.current?.closest('[data-preview-viewport]');
    if (!scrollArea) return;
    // SyntaxHighlighter renders one <span> block per line, or we can use the
    // data-line attribute injected via lineProps. Fall back to a rough estimate.
    const lineEl = scrollArea.querySelector(`[data-line="${targetLine}"]`);
    if (lineEl) {
      lineEl.scrollIntoView({ block: 'center' });
    } else {
      // Estimate line height from the pre element
      const pre = scrollArea.querySelector('pre');
      if (!pre) return;
      const lineHeight = pre.scrollHeight / (text.split('\n').length || 1);
      const offset = (targetLine - 1) * lineHeight;
      scrollArea.scrollTop = Math.max(0, offset - scrollArea.clientHeight / 2);
    }
  }, [visible, targetLine, text]);

  return (
    <div ref={content}>
      <NumberedCode code={text} language={language} wrap={wrapLines} targetLine={targetLine} />
      {(lineTruncated || fileContent.truncated) && (
        <Text as="div" variant="supporting" className="mt-2 px-3 py-1.5">
          Preview truncated ({formatSize(fileContent.size)} total)
        </Text>
      )}
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
