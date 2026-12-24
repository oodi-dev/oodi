import { CodeBlock } from '@/ui/Code';
import { MetadataItem, MetadataList } from '@/ui/MetadataList';
import { ViewerPanel } from '@/ui/Viewer';
import { ScrollArea } from '@/ui/ScrollArea';
import { Text } from '@/ui/Text';
import { formatBytes, formatCpu, formatElapsed, formatMemoryPercent, formatStarted } from '@/lib/processFormat';
import { useProcessStore } from '@/state/processStore';
import { Placeholder } from '../files/Placeholder';

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <MetadataItem label={label}>
      <Text lines={1}>{value}</Text>
    </MetadataItem>
  );
}

export function ProcessDetails() {
  const focusedPid = useProcessStore((s) => s.focusedPid);
  const process = useProcessStore((s) => s.processes.find((item) => item.pid === focusedPid));
  const snapshot = useProcessStore((s) => s.snapshot);

  if (!process) return <Placeholder>Select a process</Placeholder>;

  return (
    <ScrollArea label="Process details" className="min-h-0 flex-1">
      <div className="flex flex-col gap-4 p-4">
        <ViewerPanel className="flex gap-2 items-center min-w-0 pb-2" edge="bottom">
          <Text variant="large" weight="medium" lines={1} className="min-w-0">
            {process.name || 'Process'}
          </Text>
          <Text mono variant="supporting">
            PID {process.pid}
          </Text>
        </ViewerPanel>
        <MetadataList dense aria-label="Process details">
          <Detail label="Command" value={process.command} />
          <Detail label="Binary" value={process.binary ?? '—'} />
          <Detail label="Parent" value={process.parent_pid === null ? '—' : String(process.parent_pid)} />
          <Detail label="User" value={process.user ?? '—'} />
          <Detail label="Status" value={process.status} />
          <Detail label="CPU" value={formatCpu(process.cpu)} />
          <Detail
            label="Memory"
            value={`${formatBytes(process.memory)} (${formatMemoryPercent(process.memory, snapshot?.mem_total ?? 0)})`}
          />
          <Detail label="Virtual memory" value={formatBytes(process.virtual_memory)} />
          <Detail
            label="Disk"
            value={`${formatBytes(process.disk_read)}/s read, ${formatBytes(process.disk_write)}/s written`}
          />
          <Detail label="Elapsed" value={formatElapsed(process)} />
          <Detail label="Started" value={formatStarted(process)} />
        </MetadataList>
        <div className="flex flex-col gap-1">
          <Text variant="supporting">Command line</Text>
          <CodeBlock code={process.command} label="Command line" wrap size="sm" copy={false} />
        </div>
      </div>
    </ScrollArea>
  );
}
