import { useState } from 'react';
import type { Editor, EditorsStatus } from '../generated/protocol';
import { hideLabel } from '../lib/hideSurface';
import type { EditorSurface } from '../state/store';
import { IconButton } from '../ui/Button';
import { Menu, MenuItem } from '../ui/Menu';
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
    <Menu
      label={button.label}
      side="top"
      align="end"
      onOpenChange={(open) => open && refresh()}
      trigger={
        <IconButton
          label={button.label}
          variant={shown ? 'secondary' : 'ghost'}
          size="sm"
          icon={button.icon}
          aria-pressed={shown !== null}
        />
      }
    >
      {shown && <MenuItem onClick={onHide}>{hideLabel(shown)}</MenuItem>}
      {shown !== editor && <MenuItem onClick={onToggle}>{`Show ${label}`}</MenuItem>}
      <MenuItem
        destructive
        disabled={running !== true}
        description={running === false ? 'Not running' : undefined}
        onClick={onShutDown}
      >
        {`Shut down ${label}`}
      </MenuItem>
    </Menu>
  );
}
