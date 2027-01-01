import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerInfo, UpdateStatus } from '../generated/protocol';
import { useStore } from '../state/store';
import { useDesktopVersion } from '../hooks/useDesktopVersion';
import { PHONE_QUERY } from '../lib/touch';
import { desktopVersionMismatch } from '../lib/desktopApp';
import { cycleTabs, enterTabPanel } from '../lib/tabKeys';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Dialog, DialogBody } from '../ui/Dialog';
import { Link } from '../ui/Link';
import { LoadingText } from '../ui/LoadingText';
import { MetadataItem, MetadataList } from '../ui/MetadataList';
import { StateDot } from '../ui/StateDot';
import { Tab, TabList, TabPanel, Tabs } from '../ui/Tabs';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';
import { HealthPanel } from './HealthPanel';
import { SystemInfoPanel } from './SystemInfoPanel';

type UpdateResult = UpdateStatus | { state: 'unreachable' };

function isUpdateStatus(value: unknown): value is UpdateStatus {
  if (!value || typeof value !== 'object' || !('state' in value)) return false;
  switch (value.state) {
    case 'disabled':
      return true;
    case 'error':
      return 'message' in value && typeof value.message === 'string';
    case 'current':
    case 'available':
      return (
        'latest' in value &&
        typeof value.latest === 'string' &&
        value.latest.length > 0 &&
        (value.state === 'current' ||
          ('url' in value && typeof value.url === 'string' && value.url.startsWith('https://')))
      );
    default:
      return false;
  }
}

function checkFailed(update: UpdateResult | null) {
  return update?.state === 'error' || update?.state === 'unreachable';
}

const INFO_TABS = ['about', 'system', 'health'] as const;
type InfoTab = (typeof INFO_TABS)[number];
const TAB_LABELS: Record<InfoTab, string> = { about: 'About', system: 'System', health: 'Health' };

export function InfoDialog({ initialTab = 'about', onClose }: { initialTab?: InfoTab; onClose: () => void }) {
  // The meters are on a computer.
  const phone = useMediaQuery(PHONE_QUERY);
  const tabs = INFO_TABS.filter((id) => !phone || id !== 'system');
  const [chosen, setTab] = useState<InfoTab>(initialTab);
  const tab = tabs.includes(chosen) ? chosen : 'about';
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(true);
  const updateLine = useRef<HTMLDivElement>(null);
  const pushed = useStore((state) => state.updateStatus);
  const [update, setUpdate] = useState<UpdateResult | null>(pushed);
  const desktopVersion = useDesktopVersion();

  const showUpdate = useCallback((result: UpdateResult) => {
    const line = updateLine.current;
    if (
      (!checkFailed(result) && line?.querySelector('button:focus')) ||
      (result.state !== 'available' && line?.querySelector('a:focus'))
    ) {
      line.focus({ preventScroll: true });
    }
    setUpdate(result);
  }, []);

  // A later check in another tab can resolve a failed check here.
  useEffect(() => {
    if (pushed) showUpdate(pushed);
  }, [pushed, showUpdate]);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/info', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setInfo(await response.json());
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Could not load server information. Reopen About to try again.');
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/update', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const result: unknown = await response.json();
        if (!isUpdateStatus(result)) throw new Error();
        return result;
      })
      .catch((): UpdateResult => ({ state: 'unreachable' }))
      .then((result) => {
        if (controller.signal.aborted) return;
        showUpdate(result);
        setChecking(false);
      });
    return () => controller.abort();
  }, [attempt, showUpdate]);

  const canRetry = checkFailed(update);
  const retrying = checking && attempt > 0;
  const updateFeedback = (
    <div ref={updateLine} tabIndex={-1} data-update-feedback className="flex flex-col items-start gap-1 -ms-2 ps-2">
      <div role="status">
        {retrying && canRetry ? (
          // The retry button already announces the wait.
          <Text variant="supporting" color="secondary" aria-hidden>
            Checking for updates…
          </Text>
        ) : retrying ? (
          <LoadingText announce={false}>Checking for updates…</LoadingText>
        ) : update?.state === 'disabled' && attempt > 0 ? (
          <Text>Update checks are disabled.</Text>
        ) : (
          <UpdateLine update={update} />
        )}
      </div>
      {canRetry && (
        <Button
          size="sm"
          loading={checking}
          onClick={() => {
            setChecking(true);
            setAttempt((value) => value + 1);
          }}
        >
          Retry update check
        </Button>
      )}
    </div>
  );

  const rows: [string, string | null][] = info
    ? [
        ['Version', info.version],
        ...(desktopVersion ? [['Desktop app version', desktopVersion] as [string, string]] : []),
        ['Profile', info.profile ?? 'default'],
        ['Config file', info.config_file],
        ['State file', info.state_file],
        ['Token file', info.token_file],
        ['Log files', info.log_files ?? 'Disabled'],
        ['Credential source', info.token_source],
        ['Listening address', info.listen_address],
        ['Executable', info.executable],
      ]
    : [];

  return (
    <Dialog
      open
      onClose={onClose}
      // One height, so switching tabs doesn't resize the dialog.
      fixed
      flush
      fullscreen={phone}
      title={phone ? 'About oodi' : 'oodi'}
      onKeyDown={(e) => {
        if (!cycleTabs(e, tabs, tab, setTab)) enterTabPanel(e);
      }}
    >
      <Tabs value={tab} onChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabList label="oodi" divided className="px-1">
          {tabs.map((id) => (
            <Tab key={id} value={id}>
              {TAB_LABELS[id]}
            </Tab>
          ))}
        </TabList>
        {/* Keyed so each panel starts at the top. */}
        <DialogBody key={tab}>
          <TabPanel value="health">
            <HealthPanel />
          </TabPanel>
          <TabPanel value="system">
            <SystemInfoPanel desktopVersion={desktopVersion} />
          </TabPanel>
          <TabPanel value="about" className="flex flex-col gap-4">
            {error ? (
              <>
                <Banner status="error" title={error} />
                {updateFeedback}
              </>
            ) : !info ? (
              <LoadingText size="md">Loading server information…</LoadingText>
            ) : (
              <>
                {desktopVersionMismatch(desktopVersion, info.version) && (
                  <Banner status="warning" title={`Version mismatch: app ${desktopVersion}, server ${info.version}`} />
                )}
                <MetadataList aria-label="Server">
                  {rows.map(([label, value]) => (
                    <MetadataItem key={label} label={label}>
                      <span className="flex items-center gap-1.5">
                        <Text variant="code" className="min-w-0 select-text">
                          {value ?? 'Unavailable'}
                        </Text>
                        {label === 'Version' && <VersionDot update={update} />}
                      </span>
                      {label === 'Version' && updateFeedback}
                    </MetadataItem>
                  ))}
                </MetadataList>
              </>
            )}
          </TabPanel>
        </DialogBody>
      </Tabs>
    </Dialog>
  );
}

function VersionDot({ update }: { update: UpdateResult | null }) {
  if (update?.state !== 'current' && update?.state !== 'available') return null;
  // Decorative: the line below says the same.
  return (
    <span className="flex" data-update-state={update.state}>
      <StateDot shape={update.state === 'current' ? 'success' : 'info'} />
    </span>
  );
}

function UpdateLine({ update }: { update: UpdateResult | null }) {
  if (!update)
    return (
      <LoadingText announce={false} size="md">
        Checking for updates…
      </LoadingText>
    );
  switch (update.state) {
    case 'disabled':
      return null;
    case 'current':
      return <Text color="secondary">Up to date (latest release: {update.latest})</Text>;
    case 'available':
      return (
        <Text>
          oodi {update.latest} is available. <Link href={update.url}>Release notes</Link>
        </Text>
      );
    case 'unreachable':
      return (
        <Text color="secondary">
          <StateDot shape="error" className="me-1.5 align-middle" />
          oodi did not return an update status. Check your connection to the server and try again.
        </Text>
      );
    case 'error':
      return (
        <Text color="secondary">
          <StateDot shape="error" className="me-1.5 align-middle" />
          oodi could not check GitHub for updates. Try again later or check the server log.
        </Text>
      );
  }
}
