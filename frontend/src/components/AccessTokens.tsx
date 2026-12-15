import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { useClipboard } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { InfoTip } from '@astryxdesign/core/InfoTip';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import type { AccountToken, CreatedToken } from '../generated/protocol';
import { useActions } from '../hooks/useActions';
import { useAlertWidth } from '../lib/dialogSize';
import { call } from '../lib/teamApi';

const PATH = '/api/team/account/tokens';

const LIFETIMES = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
];

function NewToken({ created }: { created: CreatedToken }) {
  const { copy, isCopied } = useClipboard({ announce: 'Copied' });
  return (
    <VStack gap={2} hAlign="start">
      <Text type="code" className="break-all select-text" data-access-token>
        {created.token}
      </Text>
      <Button
        label={isCopied ? 'Copied' : 'Copy token'}
        icon={<Icon icon={isCopied ? 'check' : 'copy'} />}
        onClick={() => void copy(created.token)}
      />
      <Text color="secondary">
        Copy it now; it won&apos;t be shown again. Anyone who has it can use oodi as you, so never put it in a URL.
      </Text>
    </VStack>
  );
}

/** A member's personal access tokens, in Settings → Account. */
export function AccessTokens() {
  const alertWidth = useAlertWidth();
  const { busy, error, run } = useActions();
  const [tokens, setTokens] = useState<AccountToken[] | null>(null);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('90');
  const [revoking, setRevoking] = useState<AccountToken | null>(null);

  useEffect(() => {
    void run('load', async () => setTokens(await call<AccountToken[]>(PATH)));
  }, [run]);

  const create = () =>
    run('create', async () => {
      const made = await call<CreatedToken>(PATH, 'POST', { label: label.trim(), days: Number(days) });
      setCreated(made);
      setTokens((current) => [...(current ?? []), made.info]);
      setLabel('');
    });
  const revoke = (token: AccountToken) =>
    run('revoke', async () => {
      await call(`${PATH}/${token.id}`, 'DELETE');
      setTokens((current) => (current ?? []).filter((t) => t.id !== token.id));
      setCreated((current) => (current?.info.id === token.id ? null : current));
    });

  return (
    <VStack gap={3} data-access-tokens>
      <HStack gap={1} vAlign="center">
        <Heading level={3}>Access tokens</Heading>
        <InfoTip
          label="About access tokens"
          content="For using the oodi CLI, REST API, and MCP server as yourself from your own machines, with OODI_API_URL and OODI_AUTH_TOKEN. They can't manage members, invites, passkeys, or access tokens, and don't work over oodi connect."
        />
      </HStack>
      {error && <Banner status="error" title={error} />}
      <HStack gap={2} vAlign="end" wrap="wrap">
        <TextInput
          label="Token name"
          placeholder="Laptop"
          value={label}
          onChange={setLabel}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && label.trim()) void create();
          }}
          width={220}
        />
        <Selector
          label="Expires after"
          options={LIFETIMES}
          value={days}
          onChange={(value) => setDays(value ?? '90')}
          width={140}
        />
        <Button
          label="Create token"
          isLoading={busy === 'create'}
          isDisabled={!label.trim() || (!!busy && busy !== 'create')}
          onClick={() => void create()}
        />
      </HStack>
      {created && <NewToken created={created} />}
      {!!tokens?.length && (
        <List hasDividers edge="flush" aria-label="Your access tokens">
          {tokens.map((token) => {
            const expired = token.expires * 1000 <= Date.now();
            return (
              <ListItem
                key={token.id}
                label={
                  <HStack gap={2} vAlign="center">
                    <Text>{token.label}</Text>
                    {expired && <Badge label="Expired" variant="warning" />}
                  </HStack>
                }
                description={
                  <Text type="supporting" color="secondary">
                    {expired ? 'expired ' : 'expires '}
                    <Timestamp value={token.expires} format="date" type="inherit" color="inherit" />
                    {token.last_used !== null ? (
                      <>
                        {' · last used '}
                        <Timestamp value={token.last_used} format="auto" type="inherit" color="inherit" />
                      </>
                    ) : (
                      ' · never used'
                    )}
                  </Text>
                }
                endContent={
                  <IconButton
                    label={`Revoke ${token.label}`}
                    tooltip="Revoke"
                    variant="ghost"
                    size="sm"
                    icon={<Trash2 />}
                    isDisabled={!!busy}
                    onClick={() => setRevoking(token)}
                  />
                }
              />
            );
          })}
        </List>
      )}
      <AlertDialog
        isOpen={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        width={alertWidth}
        title="Revoke this access token?"
        description={`Whatever uses ${revoking?.label ?? 'it'} loses access at once. You can’t undo this.`}
        actionLabel="Revoke token"
        isActionLoading={busy === 'revoke'}
        onAction={() => revoking && void revoke(revoking).then(() => setRevoking(null))}
      />
    </VStack>
  );
}
