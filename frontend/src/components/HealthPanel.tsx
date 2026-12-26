import { useEffect, useId, useState } from 'react';
import type { HealthCheck, HealthEvent, HealthStatus } from '../generated/protocol';
import { useStore } from '../state/store';
import { browserHealth } from '../lib/browserHealth';
import { Banner } from '../ui/Banner';
import { LoadingText } from '../ui/LoadingText';
import { MetadataItem, MetadataList } from '../ui/MetadataList';
import { StateDot, type DotShape } from '../ui/StateDot';
import { Heading, Text } from '../ui/Text';

const DOT: Record<HealthStatus, { shape: DotShape; label: string }> = {
  ok: { shape: 'success', label: 'OK' },
  missing: { shape: 'done', label: 'Not available' },
  warning: { shape: 'attention', label: 'Warning' },
  error: { shape: 'error', label: 'Error' },
};

type Group = { title: string; names: string[]; checks: (HealthCheck | null)[] };
type Report = { groups: Group[]; path: string[] };

/** `/api/health/stream`'s events, as each check finishes. */
async function streamHealth(signal: AbortSignal, onEvent: (event: HealthEvent) => void) {
  const response = await fetch('/api/health/stream', { signal, cache: 'no-store' });
  if (!response.ok || !response.body) {
    // A member whose home can't be made gets the reason.
    const reason = response.ok ? '' : (await response.text()).trim();
    throw new Error(reason || `Could not check the server (${response.status}).`);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffered += value;
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as HealthEvent);
  }
}

function applyEvent(report: Report | null, event: HealthEvent): Report | null {
  if (event.type === 'plan')
    return {
      groups: event.groups.map((group) => ({
        title: group.title,
        names: group.checks,
        checks: group.checks.map(() => null),
      })),
      path: event.path,
    };
  if (!report) return report;
  const groups = report.groups.map((group, index) =>
    index === event.group
      ? { ...group, checks: group.checks.map((check, i) => (i === event.index ? event.check : check)) }
      : group,
  );
  return { ...report, groups };
}

/** Which optional programs the server found, and what this browser supports. */
export function HealthPanel() {
  const [report, setReport] = useState<Report | null>(null);
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browser, setBrowser] = useState<HealthCheck[] | null>(null);
  const osNotifications = useStore((s) => s.config?.notifications.os ?? true);

  useEffect(() => {
    const controller = new AbortController();
    streamHealth(controller.signal, (event) => setReport((report) => applyEvent(report, event)))
      .then(() => setEnded(true))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setEnded(true);
        setError(error instanceof Error ? error.message : 'Could not check the server.');
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    let current = true;
    browserHealth(osNotifications).then((checks) => current && setBrowser(checks));
    return () => {
      current = false;
    };
  }, [osNotifications]);

  const server = report?.groups.flatMap((group) => group.checks) ?? [];
  const finished = report !== null && server.every((check) => check !== null);
  const failed = error ?? (ended && !finished ? 'The server stopped before finishing its checks.' : null);
  const checks = [...server.filter((check) => check !== null), ...(browser ?? [])];
  return (
    <div className="flex flex-col gap-6 select-text">
      {failed ? (
        <Banner status="error" title={failed} />
      ) : !finished ? (
        <LoadingText size="md">Checking the server…</LoadingText>
      ) : (
        browser && <Summary checks={checks} />
      )}
      {report?.groups.map((group) => (
        <Group key={group.title} group={group} ended={ended} />
      ))}
      {browser ? (
        <Group group={{ title: 'This browser', names: browser.map((check) => check.name), checks: browser }} />
      ) : (
        // One spinner at a time: the server's comes first.
        <LoadingText size="md" reserveSpinner loading={finished || !!failed}>
          Checking this browser…
        </LoadingText>
      )}
      {report && (
        <section className="flex flex-col gap-2">
          <Heading level={3} size={4}>
            Search path
          </Heading>
          <Text as="p" color="secondary">
            Where oodi looks for your agents and Git: the server&apos;s PATH, after your home&apos;s directories in team
            mode. It can differ from your shell&apos;s.
          </Text>
          <ul className="flex flex-col gap-1">
            {report.path.map((dir, index) => (
              <li key={`${index} ${dir}`} className="break-all">
                <Text variant="code">{dir}</Text>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Summary({ checks }: { checks: HealthCheck[] }) {
  const problems = checks.filter((check) => check.status === 'error' || check.status === 'warning');
  if (!problems.length) return <Banner status="success" title="No problems found" />;
  return (
    <Banner
      status={problems.some((check) => check.status === 'error') ? 'error' : 'warning'}
      title={`Needs attention: ${problems.map((check) => check.name).join(', ')}`}
    />
  );
}

function Group({ group, ended = false }: { group: Group; ended?: boolean }) {
  const id = useId();
  return (
    <section className="flex flex-col gap-2">
      <Heading level={3} size={4} id={id}>
        {group.title}
      </Heading>
      <MetadataList aria-labelledby={id} className="gap-3">
        {group.names.map((name, index) => {
          const check = group.checks[index];
          if (!check)
            return (
              <MetadataItem key={index} label={name}>
                <Text color="secondary" data-health-checking={ended ? undefined : ''}>
                  {ended ? 'Not checked' : 'Checking…'}
                </Text>
              </MetadataItem>
            );
          return (
            <MetadataItem key={index} label={check.name}>
              <div className="flex flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <StateDot {...DOT[check.status]} />
                  <Text variant="code" className="min-w-0 break-all">
                    {check.value}
                  </Text>
                </span>
                {check.note && <Text>{check.note}</Text>}
                <Text color="secondary">{check.purpose}</Text>
                {check.path && (
                  <Text variant="code" color="secondary" className="break-all">
                    {check.path}
                  </Text>
                )}
              </div>
            </MetadataItem>
          );
        })}
      </MetadataList>
    </section>
  );
}
