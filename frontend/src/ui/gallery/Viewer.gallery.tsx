import { useState } from 'react';
import { ColumnHeader, FoldButton, GraphSurface, SortButton, ViewerPanel, ViewerRow } from '../Viewer';
import { IconButton } from '../Button';
import { Ellipsis } from 'lucide-react';
import { Text } from '../Text';
import { States } from './States';

export default function Viewers() {
  const [collapsed, fold] = useState(false);
  const [sorted, sort] = useState(true);
  return (
    <>
      <ViewerPanel fontSize={16}>
        <ColumnHeader className="flex gap-4 p-2">
          <SortButton aria-pressed={sorted} onClick={() => sort(true)}>
            PID
          </SortButton>
          <SortButton aria-pressed={!sorted} onClick={() => sort(false)}>
            Command
          </SortButton>
        </ColumnHeader>
        <ViewerRow selection="current" className="flex items-center gap-2 px-2">
          <FoldButton label="shell" collapsed={collapsed} onToggle={() => fold(!collapsed)} />
          shell
          <IconButton className="ms-auto" label="Shell actions" variant="inherit" icon={<Ellipsis />} />
        </ViewerRow>
        {!collapsed && (
          <ViewerRow className="py-1 ps-8" muted>
            editor
          </ViewerRow>
        )}
        <ViewerRow selection="inactive" className="p-2">
          build
        </ViewerRow>
        <ViewerPanel edge="top" plain className="p-2">
          Standard text size
        </ViewerPanel>
      </ViewerPanel>
      <States states={['rest', 'hover', 'pressed']}>
        {() => (
          <ViewerRow className="flex items-center gap-2">
            <GraphSurface width="24" height="32">
              <path d="M12 0V32" stroke="currentColor" />
              <circle cx="12" cy="16" r="4" fill="currentColor" />
            </GraphSurface>
            <Text mono>Initial commit</Text>
          </ViewerRow>
        )}
      </States>
    </>
  );
}
