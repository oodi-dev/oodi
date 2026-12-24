import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';

export function FilterMiss({ title, onClear }: { title: string; onClear: () => void }) {
  return (
    <EmptyState compact className="flex-1" title={title} actions={<Button onClick={onClear}>Clear filter</Button>} />
  );
}
