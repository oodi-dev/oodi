import type { CSSProperties } from 'react';
import { AppShell } from '../AppShell';
import { Bar } from '../Bar';
import { Text } from '../Text';

export default function AppShells() {
  return (
    <div className="overflow-hidden" style={{ '--btm-viewport-height': '20rem' } as CSSProperties}>
      <AppShell
        nav={
          <nav aria-label="Navigation" className="w-32 bg-muted p-3">
            <Text>Navigation</Text>
          </nav>
        }
      >
        <Bar edge="top" className="px-3 py-1">
          <Text>Bar</Text>
        </Bar>
        <Text as="p" className="p-3">
          Tab into it to reach “Skip to content”.
        </Text>
      </AppShell>
    </div>
  );
}
