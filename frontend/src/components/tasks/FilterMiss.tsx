import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { VStack } from '@astryxdesign/core/Layout';

export function FilterMiss({ title, onClear }: { title: string; onClear: () => void }) {
  return (
    <VStack className="flex-1 py-4" hAlign="center" vAlign="center">
      <EmptyState isCompact title={title} actions={<Button label="Clear filter" onClick={onClear} />} />
    </VStack>
  );
}
