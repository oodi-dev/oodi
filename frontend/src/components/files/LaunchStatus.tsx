import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack } from '@astryxdesign/core/Layout';
import { X } from 'lucide-react';
import { clsx } from 'clsx';
import { DEFAULT_TYPE_SCALE } from '@/lib/astryx-theme';

/** A request to open `path` with the server's default app. */
export interface Launch {
  path: string;
  state: 'pending' | 'accepted' | 'running' | 'failed';
  /** Why it failed. */
  reason?: string;
}

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** `launch` replaces the request for the same file and any finished ones. */
export function withLaunch(launches: Launch[], launch: Launch) {
  const others = launches.filter((other) => other.path !== launch.path);
  return [...(launch.state === 'pending' ? others.filter((other) => other.state === 'pending') : others), launch];
}

function LaunchText({ launch }: { launch: Launch }) {
  const name = <span className="btm-mono">{fileName(launch.path)}</span>;
  if (launch.state === 'pending') return <>Opening {name} on the server…</>;
  if (launch.state === 'failed')
    return (
      <>
        Couldn’t open {name}. {launch.reason}
      </>
    );
  return (
    <>
      Asked the server to open {name}. Its opener{' '}
      {launch.state === 'accepted' ? 'accepted the request' : 'is still running'}, but oodi can’t tell whether a window
      appeared.
    </>
  );
}

/** What the server's opener did, by file, since the selection can move meanwhile. */
export function LaunchStatus({ launches, onDismiss }: { launches: Launch[]; onDismiss: () => void }) {
  return (
    // Mounted while empty, so screen readers announce the first line.
    <div
      role="status"
      data-launch-status
      className="btm-sans max-h-[40%] flex-none overflow-y-auto"
      style={DEFAULT_TYPE_SCALE}
    >
      {launches.length > 0 && (
        <HStack gap={2} vAlign="center" className="border-t border-border px-3 py-1">
          <div className="min-w-0 flex-1 leading-tight [overflow-wrap:anywhere]">
            {launches.map((launch) => (
              <div key={launch.path} className={clsx(launch.state === 'failed' && 'text-error')}>
                <LaunchText launch={launch} />
              </div>
            ))}
          </div>
          {launches.every((launch) => launch.state !== 'pending') && (
            <IconButton
              data-native-keys
              className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              label="Dismiss"
              icon={<X />}
              variant="ghost"
              size="sm"
              onClick={onDismiss}
            />
          )}
        </HStack>
      )}
    </div>
  );
}
