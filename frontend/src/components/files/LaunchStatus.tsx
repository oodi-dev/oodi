import { ViewerPanel } from '@/ui/Viewer';
import { IconButton } from '@/ui/Button';
import { X } from 'lucide-react';
import { StateDot } from '@/ui/StateDot';
import { Text } from '@/ui/Text';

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
  const name = (
    <Text variant="inherit" mono>
      {fileName(launch.path)}
    </Text>
  );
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
    <ViewerPanel plain role="status" data-launch-status className="relative max-h-[40%] flex-none overflow-y-auto">
      {launches.length > 0 && (
        <ViewerPanel className="flex gap-2 items-center px-3 py-1" edge="top">
          <div className="min-w-0 flex-1 wrap-anywhere">
            {launches.map((launch) => (
              <Text as="div" key={launch.path} color={launch.state === 'failed' ? 'error' : 'primary'}>
                <StateDot
                  className="me-1.5 align-middle"
                  shape={launch.state === 'failed' ? 'error' : launch.state === 'pending' ? 'pending' : 'info'}
                />
                <LaunchText launch={launch} />
              </Text>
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
        </ViewerPanel>
      )}
    </ViewerPanel>
  );
}
