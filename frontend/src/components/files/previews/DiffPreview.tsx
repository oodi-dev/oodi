import { Text } from '@/ui/Text';
import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useFileStore } from '@/state/fileStore';
import { ScrollArea } from '@/ui/ScrollArea';
import { Placeholder } from '../Placeholder';
import { chunkDiffs, DiffRows } from '../DiffRows';

/** `note` follows a binary file's message. */
export function DiffPreview({ note }: { note?: ReactNode }) {
  const gitDiff = useFileStore((s) => s.gitDiff);
  const hunks = gitDiff?.hunks;
  const path = gitDiff?.path;
  const chunks = useMemo(() => chunkDiffs([hunks ?? []])[0], [hunks]);
  const viewportRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [path]);

  if (!gitDiff) {
    return <Placeholder>Select a file to view diff</Placeholder>;
  }

  if (gitDiff.is_binary) {
    return <Placeholder>Binary file differs{note}</Placeholder>;
  }

  if (gitDiff.hunks.length === 0) {
    return <Placeholder>No changes</Placeholder>;
  }

  return (
    <ScrollArea ref={viewportRef} label="Diff" axis="y" data-preview-viewport className="h-full">
      <div className="px-3 py-2">
        <Text as="div" color="secondary" className="mb-2 wrap-anywhere">
          {gitDiff.old_path ? `${gitDiff.old_path} → ${gitDiff.path}` : gitDiff.path}
        </Text>
        {/* A new file starts over, so it draws only what it needs. */}
        <DiffRows key={gitDiff.path} chunks={chunks} />
        {gitDiff.truncated && (
          <Text as="div" color="secondary" className="mt-4">
            Diff truncated: too large to show in full
          </Text>
        )}
      </div>
    </ScrollArea>
  );
}
