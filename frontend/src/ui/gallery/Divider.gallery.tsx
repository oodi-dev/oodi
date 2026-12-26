import { useRef } from 'react';
import { useSidebarResize } from '@/hooks/useSidebarResize';
import { Divider, ResizeHandle } from '../Divider';
import { Text } from '../Text';

export default function Dividers() {
  const root = useRef<HTMLDivElement>(null);
  const width = useSidebarResize(root, 0.4);
  const height = useSidebarResize(root, 0.4, { axis: 'y' });
  return (
    <div className="flex flex-col">
      <Text className="p-3">A page’s header</Text>
      <Divider />
      <div className="flex">
        <Text className="p-3">Its list</Text>
        <Divider vertical />
        <Text className="p-3">Its detail</Text>
      </div>
      <div ref={root} className="flex h-48">
        <Text style={{ width: width.sidebarRatio * 100 + '%' }}>List</Text>
        <ResizeHandle label="Resize list" onPointerDown={width.onDividerPointerDown} />
        <div className="flex flex-1 flex-col">
          <Text style={{ height: height.sidebarRatio * 100 + '%' }}>Preview</Text>
          <ResizeHandle horizontal label="Resize preview" onPointerDown={height.onDividerPointerDown} />
          <Text>Details</Text>
        </div>
      </div>
    </div>
  );
}
