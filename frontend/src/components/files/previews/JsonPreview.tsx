import { useState, useMemo } from 'react';
import { NumberedCode } from '@/ui/Code';
import { Text } from '@/ui/Text';
import { useFileStore } from '@/state/fileStore';
import { Button } from '@/ui/Button';

const MAX_LINES = 5000;

export function JsonPreview() {
  const fileContent = useFileStore((s) => s.fileContent);

  const [expanded, setExpanded] = useState(true);

  if (!fileContent) return null;

  const { text, lineTruncated } = useMemo(() => {
    let formatted: string;
    try {
      const parsed = JSON.parse(fileContent.content);
      formatted = JSON.stringify(parsed, null, expanded ? 2 : undefined);
    } catch {
      formatted = fileContent.content;
    }
    const lines = formatted.split('\n');
    if (lines.length > MAX_LINES) {
      return {
        text: lines.slice(0, MAX_LINES).join('\n'),
        lineTruncated: true,
      };
    }
    return { text: formatted, lineTruncated: false };
  }, [fileContent.content, expanded]);

  return (
    <div>
      <div className="mb-2 flex justify-end">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setExpanded(!expanded)}
          onMouseDown={(e) => e.preventDefault()}
        >
          {expanded ? 'Collapse' : 'Expand'}
        </Button>
      </div>
      <NumberedCode code={text} language="json" />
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
