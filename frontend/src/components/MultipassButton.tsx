import { useState } from 'react';
import { Box } from 'lucide-react';
import type { HealthLevel } from '../generated/protocol';
import { useStore } from '../state/store';
import { IconButton } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { StateDot, type DotShape } from '../ui/StateDot';
import { SandboxPanel } from './Sandbox';

const DOT: Record<HealthLevel, DotShape> = { ok: 'success', busy: 'working', down: 'done', failing: 'error' };

/** The sandbox in the narrow status bar. Elsewhere the `sandbox` command opens it. */
export function MultipassButton() {
  const available = useStore((state) => !!state.config?.multipass);
  const health = useStore((state) => state.sandboxHealth);
  const [open, setOpen] = useState(false);
  if (!available) return null;
  const label = health ? `Multipass sandbox: ${health.summary}` : 'Multipass sandbox';
  return (
    <div className="relative flex items-center gap-0.5">
      <Popover
        label="Multipass sandbox"
        side="top"
        align="end"
        open={open}
        onOpenChange={setOpen}
        className="w-90"
        trigger={<IconButton label={label} size="sm" icon={<Box />} />}
      >
        <SandboxPanel onConfirm={() => setOpen(false)} />
      </Popover>
      {/* The button's name says it. */}
      {health && (
        <span className="flex">
          <StateDot shape={DOT[health.level]} />
        </span>
      )}
    </div>
  );
}
