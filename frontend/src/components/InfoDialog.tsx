import { Button } from '@astryxdesign/core/Button';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerInfo, UpdateStatus } from '../generated/protocol';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { dialogSize } from '../lib/dialogSize';
import { Banner } from '@astryxdesign/core/Banner';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/HStack';
import { CircleArrowUp, CircleCheck } from 'lucide-react';
import { useStore } from '../state/store';
import { useDesktopVersion } from '../hooks/useDesktopVersion';
import { desktopVersionMismatch } from '../lib/desktopApp';
import { Layout, LayoutContent, LayoutHeader, VStack } from '@astryxdesign/core/Layout';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { HealthPanel } from './HealthPanel';
import { LoadingText } from './LoadingText';
import { SystemInfoPanel } from './SystemInfoPanel';
import { cycleTabs, enterTabPanel } from '../lib/tabKeys';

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

export function InfoDialog({ initialTab = 'about', onClose }: { initialTab?: InfoTab; onClose: () => void }) {
  const [tab, setTab] = useState<InfoTab>(initialTab);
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

  const updateFeedback = (
    <div ref={updateLine} tabIndex={-1} className="wrap-anywhere">
      <div role="status">
        {checking && attempt > 0 ? (
          <LoadingText isStatus={false}>Checking for updates…</LoadingText>
        ) : update?.state === 'disabled' && attempt > 0 ? (
          <Text>Update checks are disabled.</Text>
        ) : (
          <UpdateLine update={update} />
        )}
      </div>
      {checkFailed(update) && (
        <Button
          size="sm"
          label="Retry update check"
          isLoading={checking}
          onClick={() => {
            setChecking(true);
            setAttempt((value) => value + 1);
          }}
        />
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

  const changeOpen = (open: boolean) => {
    if (!open) onClose();
  };
  return (
    <Dialog
      isOpen
      onOpenChange={changeOpen}
      // A fixed height, so switching tabs doesn't resize the dialog.
      {...dialogSize('M', { fixed: true })}
      // Clicking text keeps focus here, so Tab still reaches the handler.
      tabIndex={-1}
      onKeyDown={(e) => {
        if (!cycleTabs(e, INFO_TABS, tab, setTab)) enterTabPanel(e);
      }}
    >
      <Layout
        header={<DialogHeader title="oodi" hasDivider={false} onOpenChange={changeOpen} />}
        content={
          <Layout
            header={
              <LayoutHeader paddingBlockEnd={0}>
                <TabList
                  value={tab}
                  onChange={(value) => setTab(value as InfoTab)}
                  role="tablist"
                  hasDivider
                  isFullBleed
                >
                  <Tab value="about" label="About" panelId="info-about" />
                  <Tab value="system" label="System" panelId="info-system" />
                  <Tab value="health" label="Health" panelId="info-health" />
                </TabList>
              </LayoutHeader>
            }
            content={
              <LayoutContent padding={4}>
                {tab === 'health' ? (
                  <VStack id="info-health" role="tabpanel" aria-label="Health">
                    <HealthPanel />
                  </VStack>
                ) : tab === 'system' ? (
                  <VStack id="info-system" role="tabpanel" aria-label="System">
                    <SystemInfoPanel desktopVersion={desktopVersion} />
                  </VStack>
                ) : (
                  <VStack id="info-about" role="tabpanel" aria-label="About">
                    {error ? (
                      <>
                        <Banner status="error" title={error} />
                        {updateFeedback}
                      </>
                    ) : !info ? (
                      <LoadingText size="base">Loading server information…</LoadingText>
                    ) : (
                      <VStack gap={4}>
                        {desktopVersionMismatch(desktopVersion, info.version) && (
                          <Banner
                            status="warning"
                            title={`Version mismatch: app ${desktopVersion}, server ${info.version}`}
                          />
                        )}
                        {rows.map(([label, value]) => (
                          <VStack key={label} gap={1}>
                            <Text color="secondary">{label}</Text>
                            <HStack gap={1.5} vAlign="center">
                              <Text type="code" className="wrap-anywhere select-text">
                                {value ?? 'Unavailable'}
                              </Text>
                              {label === 'Version' && <VersionIcon update={update} />}
                            </HStack>
                            {label === 'Version' && updateFeedback}
                          </VStack>
                        ))}
                      </VStack>
                    )}
                  </VStack>
                )}
              </LayoutContent>
            }
          />
        }
      />
    </Dialog>
  );
}

function VersionIcon({ update }: { update: UpdateResult | null }) {
  // Decorative: the line below says the same.
  if (update?.state === 'current')
    return <Icon icon={CircleCheck} size="sm" color="success" data-update-state="current" />;
  if (update?.state === 'available')
    return <Icon icon={CircleArrowUp} size="sm" color="warning" data-update-state="available" />;
  return null;
}

function UpdateLine({ update }: { update: UpdateResult | null }) {
  if (!update)
    return (
      <LoadingText isStatus={false} size="base">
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
          oodi {update.latest} is available.{' '}
          <Link href={update.url} isExternalLink>
            Release notes
          </Link>
        </Text>
      );
    case 'unreachable':
      return (
        <Text color="secondary">
          oodi did not return an update status. Check your connection to the server and try again.
        </Text>
      );
    case 'error':
      return (
        <Text color="secondary">oodi could not check GitHub for updates. Try again later or check the server log.</Text>
      );
  }
}
