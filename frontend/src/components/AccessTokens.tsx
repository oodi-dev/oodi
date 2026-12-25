import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { AccountToken, CreatedToken } from '../generated/protocol';
import { useActions } from '../hooks/useActions';
import { call } from '../lib/teamApi';
import { Badge } from '../ui/Badge';
import { Banner } from '../ui/Banner';
import { Button, IconButton } from '../ui/Button';
import { CopyButton } from '../ui/CopyButton';
import { ConfirmDialog } from '../ui/Dialog';
import { TextInput } from '../ui/Field';
import { InfoTip } from '../ui/InfoTip';
import { ListRow, List } from '../ui/ListRow';
import { Selector } from '../ui/Selector';
import { Text, Heading } from '../ui/Text';
import { Timestamp } from '../ui/Timestamp';

const PATH = '/api/team/account/tokens';

const LIFETIMES = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
];

function NewToken({ created }: { created: CreatedToken }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <Text className="break-all select-text" data-access-token variant="code">
        {created.token}
      </Text>
      <CopyButton label="Copy token" text={created.token} showLabel />
      <Text color="secondary">
        Copy it now; it won&apos;t be shown again. Anyone who has it can use oodi as you, so never put it in a URL.
      </Text>
    </div>
  );
}

/** A member's personal access tokens, in Settings → Account. */
export function AccessTokens() {
  const { busy, error, run } = useActions();
  const [tokens, setTokens] = useState<AccountToken[] | null>(null);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('90');
  const [revoking, setRevoking] = useState<AccountToken | null>(null);

  useEffect(() => {
    void run('load', null, async () => setTokens(await call<AccountToken[]>(PATH)));
  }, [run]);

  const create = () =>
    run('create', 'create an access token', async () => {
      const made = await call<CreatedToken>(PATH, 'POST', { label: label.trim(), days: Number(days) });
      setCreated(made);
      setTokens((current) => [...(current ?? []), made.info]);
      setLabel('');
    });
  const revoke = (token: AccountToken) =>
    run('revoke', `revoke the access token ${token.label}`, async () => {
      await call(`${PATH}/${token.id}`, 'DELETE');
      setTokens((current) => (current ?? []).filter((t) => t.id !== token.id));
      setCreated((current) => (current?.info.id === token.id ? null : current));
    });

  return (
    <div data-access-tokens className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <Heading level={3}>Access tokens</Heading>
        <InfoTip label="About access tokens">
          For using the oodi CLI, REST API, and MCP server as yourself from your own machines, with OODI_API_URL and
          OODI_AUTH_TOKEN. They can't manage members, invites, passkeys, or access tokens, and don't work over oodi
          connect.
        </InfoTip>
      </div>
      {error && <Banner status="error" title={error} role="alert" />}
      <div className="flex items-end flex-wrap gap-3">
        <TextInput
          label="Token name"
          placeholder="Laptop"
          value={label}
          onChange={setLabel}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && label.trim()) void create();
          }}
          className="w-56 max-md:w-full"
        />
        <Selector
          label="Expires after"
          options={LIFETIMES}
          value={days}
          onChange={setDays}
          className="w-36 max-md:w-full"
        />
        <Button
          className="pointer-coarse:min-h-11"
          onClick={() => void create()}
          disabled={!label.trim() || (!!busy && busy !== 'create')}
          loading={busy === 'create'}
        >
          Create token
        </Button>
      </div>
      {created && <NewToken created={created} />}
      {!!tokens?.length && (
        <List aria-label="Your access tokens" divided>
          {tokens.map((token) => {
            const expired = token.expires * 1000 <= Date.now();
            return (
              <ListRow
                key={token.id}
                description={
                  <Text variant="supporting">
                    {expired ? 'expired ' : 'expires '}
                    <Timestamp value={token.expires} format="date" />
                    {token.last_used !== null ? (
                      <>
                        {' · last used '}
                        <Timestamp value={token.last_used} format="auto" />
                      </>
                    ) : (
                      ' · never used'
                    )}
                  </Text>
                }
                title={
                  <div className="flex items-center gap-2">
                    <Text className="wrap-anywhere">{token.label}</Text>
                    {expired && <Badge variant="warning">Expired</Badge>}
                  </div>
                }
                actions={
                  <IconButton
                    label={`Revoke ${token.label}`}
                    tooltip="Revoke"
                    size="sm"
                    icon={<Trash2 />}
                    onClick={() => setRevoking(token)}
                    disabled={!!busy}
                  />
                }
              />
            );
          })}
        </List>
      )}
      <ConfirmDialog
        title="Revoke this access token?"
        description={`Whatever uses ${revoking?.label ?? 'it'} loses access at once. You can’t undo this.`}
        open={revoking !== null}
        loading={busy === 'revoke'}
        action="Revoke token"
        onConfirm={() => revoking && void revoke(revoking).then(() => setRevoking(null))}
        onClose={() => setRevoking(null)}
      />
    </div>
  );
}
