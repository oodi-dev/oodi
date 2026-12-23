import { useState } from 'react';
import { Button } from '../Button';
import { ContextMenu, MenuItem } from '../Menu';
import { Text } from '../Text';

export default function ContextMenus() {
  const [last, setLast] = useState('Nothing picked yet');
  return (
    <>
      <ContextMenu
        label="Window"
        items={
          <>
            <MenuItem onClick={() => setLast('Rename')}>Rename</MenuItem>
            <MenuItem destructive onClick={() => setLast('Kill')}>
              Kill window
            </MenuItem>
          </>
        }
        className="grid h-40 place-items-center rounded-lg border border-border bg-surface"
      >
        <Button>Press with the right button, or hold</Button>
      </ContextMenu>
      <Text as="p" role="status">
        {last}
      </Text>
    </>
  );
}
