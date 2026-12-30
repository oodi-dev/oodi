import { type CSSProperties } from 'react';
import { Cog, Menu } from 'lucide-react';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import { getPrefix } from '../state/configDefaults';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import { useTerminalPalette } from './OodiTheme';
import { Button } from '../ui/Button';
import { ArmedKey } from '../ui/KeyHint';
import { Token } from '../ui/Token';
import { activeLineColor } from '../ui/tokens';
import { Tooltip } from '../ui/Tooltip';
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
    <div
      className="btm-mono flex min-w-0 items-center gap-2 px-2"
      // The current window's underline matches the active pane's line.
      style={{ '--btm-tab-line': activeLineColor(palette) } as CSSProperties}
      role="toolbar"
      aria-label="Terminal controls"
    >
      <Button
        // There's no location bar here: this opens the nav drawer.
        icon={<Menu />}
        variant="ghost"
        size="sm"
        // The windows and tools keep their room.
        className="max-w-1/2 shrink"
        onClick={() => {
          const state = useStore.getState();
          state.setOverlay(null);
          state.setSettingsOpen(false);
          state.setGoToOpen(false);
          state.setRecentWindowsOpen(false);
          state.setMobileNavOpen(true);
        }}
      >
        {session.name}
      </Button>
      {session.owner && (
        <Tooltip content={SYSTEM_SESSION_TIP}>
          <Token color="teal" icon={<Cog />} hideLabel>
            system
          </Token>
        </Tooltip>
      )}
      <WindowTabs session={session} send={send} className="min-w-28 flex-1" />
      {prefixActive && <ArmedKey keys={getPrefix(config)} />}
      <MultipassButton />
      <WindowTools session={session} send={send} compact />
    </div>
  );
}
