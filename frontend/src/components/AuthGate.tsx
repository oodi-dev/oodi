import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { CenteredPage } from '../ui/CenteredPage';
import { TextInput } from '../ui/Field';
import { Place } from '../ui/Screen';
import { Heading } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';
import { signInPath } from '../lib/signIn';
import { PHONE_QUERY } from '../lib/touch';

// auth.rs answers 403 when Host/Origin isn't an allowed authority.
function failureMessage(status: number) {
  return status === 403
    ? `oodi refused this address. Restart it with --public-url ${location.origin}.`
    : `oodi returned HTTP ${status}. Check that the server is running.`;
}

const TITLE = 'Connect to oodi';

/**
 * Over an oodi connect relay, and in team mode, browsers sign in with a
 * passkey on the server's own page, which comes back here after.
 */
export function needsPasskey(response: Response): boolean {
  if (response.status !== 401 || response.headers.get('x-oodi-login') !== 'passkey') return false;
  location.replace(signInPath());
  return true;
}

// Vite serves the development HTML itself, so it cannot issue the backend's
// browser password challenge. This gate authenticates before opening sockets.
export function AuthGate({ children }: { children: ReactNode }) {
  const [authenticated, setAuthenticated] = useState(false);
  // Until the first probe answers, show nothing rather than the form.
  const [probing, setProbing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const phone = useMediaQuery(PHONE_QUERY);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/sessions', { signal: controller.signal, cache: 'no-store' })
      .then((response) => {
        if (needsPasskey(response)) return;
        setAuthenticated(response.ok);
        if (!response.ok && response.status !== 401) setError(failureMessage(response.status));
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setError('Could not reach oodi. Check that the server is running.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setProbing(false);
      });
    const requireAuth = () => setAuthenticated(false);
    window.addEventListener('oodi-auth-required', requireAuth);
    return () => {
      controller.abort();
      window.removeEventListener('oodi-auth-required', requireAuth);
    };
  }, []);
  if (authenticated) return children;
  if (probing) return null;
  const form = (
    <form
      id="access-token"
      className="flex flex-col gap-6"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError('');
        try {
          const response = await fetch('/api/sessions', {
            headers: { Authorization: `Bearer ${token.trim()}` },
            cache: 'no-store',
          });
          if (!response.ok)
            throw new Error(
              response.status === 401 ? 'The access token is incorrect.' : failureMessage(response.status),
            );
          setToken('');
          setAuthenticated(true);
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Could not connect.');
        } finally {
          setBusy(false);
        }
      }}
    >
      {!phone && <Heading level={1}>{TITLE}</Heading>}
      <div className="flex flex-col gap-4">
        <TextInput
          label="Access token"
          type="password"
          autoComplete="current-password"
          value={token}
          onChange={setToken}
          required
          // Not `disabled`, which would drop the focus.
          readOnly={busy}
          description="Use the token from the file shown when oodi starts."
          error={error}
        />
        {/* The field shows it, but isn't read again while it has the focus. */}
        <span role="alert" className="sr-only">
          {error}
        </span>
        <Button type="submit" variant="primary" loading={busy} disabled={!token.trim()}>
          Connect
        </Button>
      </div>
    </form>
  );
  return <CenteredPage place={phone && <Place context={location.host} title={TITLE} />}>{form}</CenteredPage>;
}
