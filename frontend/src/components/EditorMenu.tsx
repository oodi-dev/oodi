import { useState } from 'react';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { IconButton } from '@astryxdesign/core/IconButton';
import type { Editor, EditorsStatus } from '../generated/protocol';
import { hideLabel } from '../lib/hideSurface';
import type { EditorSurface } from '../state/store';
import { editorButton } from './EditorIcon';

/**
 * Menu of a built-in editor: show or hide it, or shut its server down. While
 * another editor covers the pane, the button names that one and hides it too.
 */
export function EditorMenu({
  editor,
  shown,
  onToggle,
  onHide,
  onShutDown,
}: {
  editor: Exclude<Editor, 'pane' | 'native'>;
  /** The editor shown over the active pane, if any. */
  shown: EditorSurface | null;
  onToggle: () => void;
  onHide: () => void;
  onShutDown: () => void;
}) {
  const { label } = editorButton(editor);
  const button = editorButton(shown ?? editor);
  // Unknown until the menu has asked.
  const [running, setRunning] = useState<boolean | null>(null);
  const refresh = () => {
    setRunning(null);
    fetch('/api/editors')
      .then((r) => (r.ok ? (r.json() as Promise<EditorsStatus>) : Promise.reject(new Error(r.statusText))))
      .then((status) => setRunning(status.running.includes(editor)))
      .catch(() => setRunning(true));
  };
  return (
    <DropdownMenu
      placement="above"
      alignment="end"
      presentation="adaptive"
      hasChevron={false}
      onOpenChange={(open) => open && refresh()}
      renderTrigger={(props) => (
        <IconButton
          label={button.label}
          tooltip={button.label}
          variant={shown ? 'secondary' : 'ghost'}
          size="sm"
          icon={button.icon}
          aria-pressed={shown !== null}
          {...props}
        />
      )}
      items={[
        ...(shown ? [{ label: hideLabel(shown), onClick: onHide }] : []),
        ...(shown === editor ? [] : [{ label: `Show ${label}`, onClick: onToggle }]),
        {
          label: `Shut down ${label}`,
          description: running === false ? 'Not running' : undefined,
          variant: 'destructive',
          isDisabled: running !== true,
          onClick: onShutDown,
        },
      ]}
    />
  );
}
