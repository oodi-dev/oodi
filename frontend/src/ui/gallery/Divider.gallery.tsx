import { useRef } from 'react';
import { useSidebarResize } from '@/hooks/useSidebarResize';
import { Divider, ResizeHandle } from '../Divider';
import { Text } from '../Text';

export default function Dividers() {
  const root = useRef<HTMLDivElement>(null);
  const width = useSidebarResize(root, 0.4);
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
        <Text>Details</Text>
      </div>
    </div>
  );
}
