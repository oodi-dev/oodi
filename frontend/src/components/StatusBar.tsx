import { type CSSProperties } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Token } from '@astryxdesign/core/Token';
import { HStack } from '@astryxdesign/core/Layout';
import { Cog, Menu } from 'lucide-react';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import { getPrefix } from '../state/configDefaults';
import { KeyCap } from './KeyHint';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import { useTerminalPalette } from './OodiTheme';
import { activeLineColor } from '../lib/astryx-theme';
import { MultipassButton } from './MultipassButton';
import { WindowTabs, WindowTools } from './WindowControls';

/** Narrow screens' footer under a window; wider ones have the location bar on top instead. */
export function StatusBar({ sessionId, send }: { sessionId: string; send: (message: ClientMessage) => void }) {
  const sessions = useStore((state) => state.allSessions);
  const config = useStore((state) => state.config);
  const prefixActive = useStore((state) => state.prefixActive);
  const palette = useTerminalPalette();
  const session = sessions.find((session) => session.id === sessionId);
  if (!session) return null;
  return (
    <HStack
      gap={2}
      paddingInline={2}
      vAlign="center"
      className="btm-mono min-w-0"
      // The current window's underline matches the active pane's line.
      style={{ '--btm-tab-line': activeLineColor(palette) } as CSSProperties}
      role="toolbar"
      aria-label="Terminal controls"
    >
      <Button
        label={session.name}
        // There's no location bar here: this opens the nav drawer.
        icon={<Menu />}
        variant="ghost"
        size="sm"
        onClick={() => {
          const state = useStore.getState();
          state.setOverlay(null);
          state.setSettingsOpen(false);
          state.setGoToOpen(false);
          state.setRecentWindowsOpen(false);
          state.setMobileNavOpen(true);
        }}
      />
      {session.owner && (
        <Token label="system" size="sm" color="teal" icon={<Cog />} isLabelHidden description={SYSTEM_SESSION_TIP} />
      )}
      <WindowTabs session={session} send={send} className="min-w-0 flex-1" />
      {prefixActive && <KeyCap keys={getPrefix(config)} />}
      <MultipassButton />
      <WindowTools session={session} send={send} compact />
    </HStack>
  );
}
