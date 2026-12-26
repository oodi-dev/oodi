import { Fragment } from 'react';
import type { EditorKey } from '../lib/nativeEditor/keyHelp';
import { KeyCap } from '../ui/KeyCap';
import { Text } from '../ui/Text';

/** The native editor's keys for one thing: alternatives, each a sequence of caps. */
export function EditorKeys({ keys }: { keys: EditorKey[] }) {
  return (
    <span
      className="flex flex-wrap items-center justify-end gap-2"
      data-editor-keys={keys
        .map((key) => key.caps.join(' ') + (key.modes ? ` (${key.modes.join(', ')})` : ''))
        .join(' | ')}
    >
      {keys.map((key, i) => (
        <Fragment key={i}>
          {i > 0 && <Text variant="supporting">or</Text>}
          {/* Wider than a chord's own gap, so `⌘K ⌘I` reads as two steps. */}
          <span className="flex flex-none items-center gap-3">
            {key.caps.map((cap, j) => (
              <KeyCap key={j} keys={cap} />
            ))}
          </span>
          {key.modes && <Text variant="supporting">({key.modes.join(', ')})</Text>}
        </Fragment>
      ))}
    </span>
  );
}
