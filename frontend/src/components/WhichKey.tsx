import { keyCapKeys, showKeys } from '../lib/nativeEditor/keyLayer';
import type { PendingKeys } from '../lib/nativeEditor/sequences';
import { Card } from '../ui/Card';
import { KeyCap } from '../ui/KeyCap';
import { Text } from '../ui/Text';

/** What can follow the keys pending in the native editor, after which-key.nvim. */
export function WhichKey({ pending }: { pending: PendingKeys }) {
  return (
    <div role="status" aria-label={`Keys after ${showKeys(pending.keys)}`}>
      <Card elevation="md" glass className="pointer-events-auto p-2">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(--spacing(64),1fr))] gap-x-6 gap-y-1">
          {pending.rows.map((row) => (
            <div key={row.key} className="flex min-w-0 items-center gap-2" data-which-key={row.key}>
              <span className="flex w-12 flex-none justify-end">
                <KeyCap keys={keyCapKeys(row.key)} />
              </span>
              <Text variant="supporting" color={row.group ? 'accent' : 'primary'} lines={1}>
                {row.group ? `+${row.label}` : row.label}
              </Text>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
