import { useEffect, useState, type SVGProps } from 'react';
import type { TailscaleStatus } from '../generated/protocol';
import { useStore } from '../state/store';
import { IconButton } from '../ui/Button';
import { cn } from '../ui/cn';
import { CopyButton } from '../ui/CopyButton';
import { RowTrigger } from '../ui/ListRow';
import { Popover } from '../ui/Popover';
import { QrCode } from '../ui/QrCode';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';

/** Tailscale's nine-dot mark. */
function TailscaleGlyph(props: SVGProps<SVGSVGElement>) {
  const lit = new Set([3, 4, 5, 7]);
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
      {Array.from({ length: 9 }, (_, i) => (
        <circle key={i} cx={4 + (i % 3) * 8} cy={4 + Math.floor(i / 3) * 8} r={3} fillOpacity={lit.has(i) ? 1 : 0.3} />
      ))}
    </svg>
  );
}

/** A code `/pair` exchanges once for this server's sign-in. */
function issuePairingCode(): Promise<{ code: string; expires_in: number }> {
  return fetch('/api/pair', { method: 'POST' }).then((response) =>
    response.ok ? response.json() : Promise.reject(new Error(response.statusText)),
  );
}

/** A one-time sign-in link for this tailnet address, renewed before it expires. */
function PairingQr({ url }: { url: string }) {
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const issue = () =>
      issuePairingCode().then(
        ({ code, expires_in }) => {
          if (disposed) return;
          setCode(code);
          setFailed(false);
          timer = setTimeout(issue, expires_in * 750);
        },
        () => !disposed && setFailed(true),
      );
    void issue();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);
  if (failed) return <Text variant="supporting">Could not create a sign-in code.</Text>;
  if (!code) return <div className="size-48" />;
  return (
    <div className="flex flex-col items-center gap-2">
      <QrCode text={`${url}/pair?code=${code}`} />
      <div className="flex items-center gap-1">
        <Text variant="supporting">
          Scan to open oodi on a phone or tablet on your tailnet, or copy the link to another computer. Each code signs
          in once.
        </Text>
        <CopyButton
          label="Copy sign-in link"
          size="sm"
          // Each copy gets its own code: the shown one may have been scanned.
          text={() => issuePairingCode().then(({ code }) => `${url}/pair?code=${code}`)}
        />
      </div>
    </div>
  );
}

// Mounted only while the popover is open, as it issues codes.
function Details({ status }: { status: TailscaleStatus }) {
  const teamUrl = useStore((s) => s.config?.team_url ?? null);
  if (status.state === 'starting') return <Text color="secondary">Setting up tailscale serve…</Text>;
  if (status.state === 'error')
    return (
      <div className="flex flex-col gap-1">
        <Text className="wrap-anywhere">{status.message}</Text>
        <Text variant="supporting">oodi keeps retrying.</Text>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <Text mono className="wrap-anywhere select-text">
          {status.url}
        </Text>
        <CopyButton label="Copy address" size="sm" text={status.url} />
      </div>
      {teamUrl ? (
        // Pairing codes sign in with the token, which team mode refuses.
        <Text variant="supporting">
          Members sign in with their passkeys at <span className="wrap-anywhere select-text">{teamUrl}</span>, not here.
        </Text>
      ) : (
        <>
          {/* Relayed tabs can't issue pairing codes, which sign in with the token. */}
          {!useStore.getState().config?.relayed && <PairingQr url={status.url} />}
          <Text variant="supporting">Or open the address and sign in with this server's access token.</Text>
        </>
      )}
    </div>
  );
}

/** The tailnet address of a server started with `--tailscale`, in the side nav's footer. A `row` says so in words. */
export function TailscaleButton({ tooltips = true, row = false }: { tooltips?: boolean; row?: boolean }) {
  const status = useStore((state) => state.tailscale);
  if (!status) return null;
  const label =
    status.state === 'serving' ? 'Tailnet' : status.state === 'error' ? 'Tailnet: not serving' : 'Tailnet: starting';
  const glyph = <TailscaleGlyph opacity={status.state === 'serving' ? 1 : 0.5} />;
  return (
    <span className={cn('relative', row ? 'flex' : 'inline-flex')}>
      <Popover
        label="Tailnet"
        side="top"
        align="start"
        className="w-90"
        trigger={
          row ? (
            <RowTrigger icon={glyph}>{label}</RowTrigger>
          ) : (
            <IconButton label={label} tooltip={tooltips ? label : false} size="sm" icon={glyph} />
          )
        }
      >
        <Details status={status} />
      </Popover>
      {/* On the corner, as the About button's update dot, so it doesn't widen the row. The button's name says it. */}
      {status.state === 'error' && (
        <span
          data-tailscale-dot
          className={cn(
            'pointer-events-none absolute flex',
            row ? 'end-2 top-1/2 -translate-y-1/2' : 'end-0.5 top-0.5',
          )}
        >
          <StateDot shape="attention" />
        </span>
      )}
    </span>
  );
}
