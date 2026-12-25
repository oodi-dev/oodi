import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, Trash2 } from 'lucide-react';
import type { ConnectStatus, PasskeySummary } from '../generated/protocol';
import { useStore } from '../state/store';
import { useLateAnswer } from '../hooks/useLateAnswer';
import { needsPasskey } from './AuthGate';
import type { SettingsExit } from './ConfigPage';
import { QrCode } from '../ui/QrCode';
import { Banner } from '../ui/Banner';
import { Button, IconButton, ButtonLink } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { CopyButton } from '../ui/CopyButton';
import { ConfirmDialog } from '../ui/Dialog';
import { TextInput } from '../ui/Field';
import { InfoTip } from '../ui/InfoTip';
import { Link } from '../ui/Link';
import { ListRow, List } from '../ui/ListRow';
import { MetadataList, MetadataItem } from '../ui/MetadataList';
import { StateDot } from '../ui/StateDot';
import { Text, Heading } from '../ui/Text';
import { Timestamp } from '../ui/Timestamp';
import { EmptyState } from '../ui/EmptyState';

type Dot = 'success' | 'working' | 'attention' | 'error';

function Row({ label, dot, text, detail }: { label: string; dot: Dot; text: string; detail?: ReactNode }) {
  return (
    <MetadataItem label={label}>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <StateDot shape={dot} />
          <Text>{text}</Text>
        </div>
        {detail}
      </div>
    </MetadataItem>
  );
}

function Tunnel({ status }: { status: ConnectStatus }) {
  const { tunnel, relay } = status;
  switch (tunnel.state) {
    case 'up':
      return <Row label="Tunnel" dot="success" text={`Connected through ${relay}`} />;
    case 'connecting':
      return <Row label="Tunnel" dot="working" text={`Connecting to ${relay}…`} />;
    case 'replaced':
      return (
        <Row
          label="Tunnel"
          dot="attention"
          text="Replaced by another connection"
          detail={<Text color="secondary">Is this registration in use on another machine?</Text>}
        />
      );
    case 'failed':
      return (
        <Row label="Tunnel" dot="error" text="Couldn't start" detail={<Text color="secondary">{tunnel.error}</Text>} />
      );
    case 'down':
      return (
        <Row
          label="Tunnel"
          dot="error"
          text={`Can't reach ${relay}; retrying`}
          detail={<Text color="secondary">{tunnel.error}</Text>}
        />
      );
  }
}

function Certificate({ status }: { status: ConnectStatus }) {
  const { certificate, acme } = status;
  const pending = acme ? 'Self-signed until one is issued.' : 'Browsers warn about it.';
  const certificateRow = !certificate ? (
    <Row
      label="Certificate"
      dot="attention"
      text="No usable certificate"
      detail={<Text color="secondary">{pending}</Text>}
    />
  ) : certificate.self_signed ? (
    <Row label="Certificate" dot="attention" text="Self-signed" detail={<Text color="secondary">{pending}</Text>} />
  ) : (
    <Row
      label="Certificate"
      dot="success"
      text={`Issued by ${certificate.issuer}`}
      detail={
        <Text color="secondary">
          Expires <Timestamp value={certificate.not_after} format="date" />
        </Text>
      }
    />
  );
  return (
    <>
      {certificateRow}
      {acme && (
        <Row
          label="Renewal"
          dot={acme.stopped || acme.error ? 'attention' : 'success'}
          text={acme.directory}
          detail={
            acme.stopped ? (
              <Text color="secondary">The registration changed; restart oodi.</Text>
            ) : acme.error ? (
              <Text color="secondary">{acme.error}</Text>
            ) : acme.renews_at !== null ? (
              <Text color="secondary">
                Renews <Timestamp value={acme.renews_at} format="relative" />
              </Text>
            ) : null
          }
        />
      )}
    </>
  );
}

function Address({ url }: { url: string }) {
  return (
    <MetadataItem label="Address">
      <div className="flex items-center gap-1">
        <Text className="break-all select-text" variant="code">
          {url}
        </Text>
        <CopyButton label="Copy address" text={url} size="sm" />
      </div>
    </MetadataItem>
  );
}

/** A one-time enrollment link, as `oodi connect-enroll` prints it. */
function EnrollmentLink({ url, expires, onExpired }: { url: string; expires: number; onExpired: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onExpired, Math.max(0, expires * 1000 - Date.now()));
    return () => clearTimeout(timer);
  }, [expires, onExpired]);
  return (
    <div className="flex flex-col items-start gap-2">
      <QrCode text={url} />
      <Text className="break-all select-text" variant="code">
        {url}
      </Text>
      <div className="flex flex-wrap gap-3">
        <CopyButton label="Copy link" text={url} showLabel />
        <ButtonLink icon={<ExternalLink aria-hidden />} href={url} target="_blank">
          Open
        </ButtonLink>
      </div>
      <Text color="secondary">
        Open it on the device that gets the passkey, or scan it there. It works once and expires{' '}
        <Timestamp value={expires} format="relative" />. Anyone with this link gets a shell on this machine.
      </Text>
    </div>
  );
}

/** oodi connect: this machine's address, tunnel, certificate, and passkeys. */
export function ConnectSettings({ status, exit }: { status: ConnectStatus; exit: SettingsExit }) {
  const relayed = useStore((s) => s.config?.relayed ?? false);
  const teamUrl = useStore((s) => s.config?.team_url ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const [link, setLink] = useState<{ url: string; expires: number } | null>(null);
  const [removing, setRemoving] = useState<PasskeySummary | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const enrolled = useRef(status.passkeys.length);
  const sending = useLateAnswer(true);

  // A used link has done its job.
  useEffect(() => {
    if (status.passkeys.length > enrolled.current) setLink(null);
    enrolled.current = status.passkeys.length;
  }, [status.passkeys.length]);

  const act = async (name: string, path: string, method: string, what: string): Promise<Response | null> => {
    const late = sending(what);
    setBusy(name);
    setError(null);
    try {
      const response = await fetch(path, { method, cache: 'no-store' });
      if (needsPasskey(response)) return null;
      if (!response.ok) {
        const message = (await response.text()) || response.statusText;
        if (late(message)) return null;
        // Over the relay, changes take a sign-in under 5 minutes old.
        if (response.status === 403 && message.includes('reauth')) setReauth(true);
        else setError(message);
        return null;
      }
      setReauth(false);
      return response;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'The request failed.';
      if (!late(message)) setError(message);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const enroll = async () => {
    const response = await act('enroll', '/api/connect/enrollments', 'POST', 'add a passkey');
    if (!response) return;
    const { url, expires_in }: { url: string; expires_in: number } = await response.json();
    setLink({ url, expires: Math.floor(Date.now() / 1000) + expires_in });
  };

  const remove = async (passkey: PasskeySummary) => {
    await act('remove', `/api/connect/passkeys/${encodeURIComponent(passkey.id)}`, 'DELETE', 'remove the passkey');
    setRemoving(null);
  };

  const signOut = async () => {
    await act('sign-out', '/api/connect/sign-out-everywhere', 'POST', 'sign out everywhere');
    setSigningOut(false);
  };

  const reauthUrl = '/connect/login?reauth';
  const thisBrowser = relayed
    ? ' If this browser signed in with it, it is signed out too.' +
      (exit.warning ? ' Signing out discards pending changes in Settings.' : '')
    : '';
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <Heading level={3} id="connect-machine">
          This machine
        </Heading>
        <MetadataList aria-labelledby="connect-machine">
          <Address url={status.public_url} />
          <Tunnel status={status} />
          <Certificate status={status} />
        </MetadataList>
      </div>

      {teamUrl ? (
        // Members' own passkeys sign in there; the machine's aren't used.
        <Text variant="supporting" className="wrap-anywhere">
          Team mode is on: members sign in at {teamUrl} with their own passkeys.
        </Text>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-1">
            <Heading level={3}>Passkeys</Heading>
            <InfoTip label="About passkeys">
              Browsers reaching this machine through the relay sign in with one of these.
            </InfoTip>
          </div>
          {reauth && (
            <Banner
              status="warning"
              title="Sign in again to change passkeys"
              actions={
                <ButtonLink
                  size="sm"
                  href={reauthUrl}
                  onClick={(event) => {
                    if (!exit.warning || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    exit.requestClose(() => location.assign(reauthUrl), 'Discard and continue');
                  }}
                >
                  Sign in again
                </ButtonLink>
              }
            >
              Over the relay, changes take a sign-in from the last 5 minutes.
            </Banner>
          )}
          {error && <Banner status="error" title={error} role="alert" />}
          {status.passkeys.length ? (
            <List divided aria-label="Passkeys">
              {status.passkeys.map((passkey) => (
                <ListRow
                  key={passkey.id}
                  description={
                    <Text variant="supporting">
                      Added <Timestamp value={passkey.created} format="date" />
                      {passkey.last_used !== null && (
                        <>
                          {' · last used '}
                          <Timestamp value={passkey.last_used} format="auto" />
                        </>
                      )}
                    </Text>
                  }
                  title={passkey.label}
                  actions={
                    <IconButton
                      label={`Remove ${passkey.label}`}
                      tooltip="Remove"
                      size="sm"
                      icon={<Trash2 />}
                      onClick={() => setRemoving(passkey)}
                      disabled={!!busy}
                    />
                  }
                />
              ))}
            </List>
          ) : (
            <EmptyState
              title="No passkeys yet"
              description="Add one to sign in to this machine from anywhere."
              compact
            />
          )}
          <div className="flex flex-wrap gap-3">
            <Button variant="primary" onClick={() => void enroll()} loading={busy === 'enroll'}>
              Add a passkey
            </Button>
            <Button variant="destructive" onClick={() => setSigningOut(true)} disabled={!!busy}>
              Sign out everywhere
            </Button>
          </div>
          {link && <EnrollmentLink url={link.url} expires={link.expires} onExpired={() => setLink(null)} />}
        </div>
      )}

      <ConfirmDialog
        title="Remove this passkey?"
        description={`${removing?.label ?? 'It'} can no longer sign in, and browsers signed in with it are signed out.${thisBrowser}`}
        open={removing !== null}
        loading={busy === 'remove'}
        action="Remove passkey"
        onConfirm={() => removing && void remove(removing)}
        onClose={() => setRemoving(null)}
      />
      <ConfirmDialog
        title="Sign out everywhere?"
        description={`Every browser signed in through the relay is signed out and its terminals close.${relayed ? ' This browser too.' : ''} Passkeys stay enrolled.${relayed ? exit.warning : ''}`}
        open={signingOut}
        loading={busy === 'sign-out'}
        action="Sign out everywhere"
        onConfirm={() => void signOut()}
        onClose={() => setSigningOut(false)}
      />
    </div>
  );
}

const LETS_ENCRYPT_TERMS = 'https://letsencrypt.org/repository/';

/** Sign-up with an invite code, for a server not yet on oodi connect. */
export function ConnectSetup() {
  const [invite, setInvite] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A server without a state file can't keep a registration.
  const [available, setAvailable] = useState(true);
  useEffect(() => {
    let current = true;
    fetch('/api/connect/register', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { available?: boolean } | null) => {
        if (current && body?.available === false) setAvailable(false);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  const sending = useLateAnswer(true);
  const connect = async () => {
    const late = sending('set up oodi connect');
    const fail = (message: string) => {
      if (!late(message)) setError(message);
    };
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/connect/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invite: invite.trim(), accept_acme_terms: agreed }),
        cache: 'no-store',
      });
      // On success, the pushed status replaces this form.
      if (!response.ok) fail((await response.text()) || response.statusText);
    } catch (failure) {
      fail(failure instanceof Error ? failure.message : 'The request failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Heading level={3}>oodi connect</Heading>
        <Text color="secondary">
          Reach this server from anywhere at its own address, signed in with a passkey. The relay passes connections
          through without decrypting them.
        </Text>
      </div>
      {!available && (
        <Banner status="info" title="Sign-up needs a state directory">
          oodi found none (XDG_STATE_HOME or HOME) to keep this server's registration in.
        </Banner>
      )}
      {error && <Banner status="error" title={error} role="alert" />}
      <TextInput
        label="Invite code"
        placeholder="btmi_…"
        value={invite}
        onChange={(value) => setInvite(value)}
        disabled={busy || !available}
      />
      <div className="flex flex-col gap-1">
        <Checkbox
          label="I agree to Let's Encrypt's Subscriber Agreement"
          onChange={(checked) => setAgreed(checked)}
          disabled={busy || !available}
          checked={agreed}
        />
        <Text variant="supporting">
          Let&apos;s Encrypt issues this machine&apos;s certificate:{' '}
          <Link href={LETS_ENCRYPT_TERMS}>its Subscriber Agreement</Link>.
        </Text>
      </div>
      <div className="flex">
        <Button
          variant="primary"
          onClick={() => void connect()}
          disabled={!invite.trim() || !agreed || !available}
          loading={busy}
        >
          Connect
        </Button>
      </div>
    </div>
  );
}
