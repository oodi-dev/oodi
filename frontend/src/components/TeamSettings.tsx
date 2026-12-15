import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, RefreshCw, Trash2 } from 'lucide-react';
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
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import type {
  Account,
  AccountPasskey,
  AgentSetup,
  AgentSkill,
  CreatedInvite,
  InviteView,
  MemberRemoval,
  MemberView,
  Role,
  TeamMe,
} from '../generated/protocol';
import { cliLabel } from '../lib/agents';
import { useAlertWidth } from '../lib/dialogSize';
import { removalSummary, returnNote } from '../lib/memberRemoval';
import { checkSummary, disableNote, failedTitle, signInMethods } from '../lib/memberSignIn';
import { createPasskey } from '../lib/passkeys';
import { signInPath, signOut } from '../lib/signIn';
import { needsPasskey } from './AuthGate';
import { MemberAvatar } from './MemberAvatar';
import { QrCode } from './QrCode';

/** A failed request, with the server's message. */
class Failed extends Error {}

/** A team API request; JSON in and out. Passkey 401s go to the sign-in page. */
async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: 'no-store',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Failed("Couldn't reach oodi.");
  }
  if (needsPasskey(response)) throw new Failed('Sign in again.');
  if (!response.ok) throw new Failed((await response.text()) || response.statusText);
  return (response.status === 204 ? null : await response.json()) as T;
}

const message = (error: unknown) => (error instanceof Error ? error.message : 'The request failed.');

const REFRESH_MS = 5000;

/**
 * Calls `refresh` every few seconds while the tab is visible, and when it is
 * shown or focused again, so what others change shows up.
 */
function useRefresh(refresh: () => void) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') latest.current();
    };
    const timer = setInterval(tick, REFRESH_MS);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
}

/**
 * Runs one request at a time (others are dropped), keeping its name while
 * busy and its error.
 */
function useActions() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = useCallback(async <T,>(name: string, action: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(name);
    setError(null);
    try {
      return await action();
    } catch (failure) {
      setError(message(failure));
      return undefined;
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);
  return { busy, error, run };
}

const ROLE_OPTIONS = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin', description: 'Also invites and manages members, and upgrades the server.' },
];

function InviteLink({ invite }: { invite: CreatedInvite }) {
  const { copy, isCopied } = useClipboard({ announce: 'Copied' });
  return (
    <VStack gap={2} hAlign="start">
      <QrCode text={invite.url} />
      <Text type="code" className="break-all select-text" data-invite-link>
        {invite.url}
      </Text>
      <Button
        label={isCopied ? 'Copied' : 'Copy link'}
        icon={<Icon icon={isCopied ? 'check' : 'copy'} />}
        onClick={() => void copy(invite.url)}
      />
      <Text color="secondary">
        Send it to the new {invite.invite.role}. It works once and expires{' '}
        <Timestamp value={invite.invite.expires} format="relative" type="inherit" color="inherit" />; it won&apos;t be
        shown again.
      </Text>
    </VStack>
  );
}

/** When the identity provider was last asked about the members, and what went wrong if it didn't answer. */
function ProviderChecks({ members, sso }: { members: MemberView[]; sso: string }) {
  const summary = checkSummary(members);
  if (!summary) return null;
  const { at, failed } = summary;
  const last = at !== null && <Timestamp value={at} format="auto" type="inherit" color="inherit" />;
  if (failed) {
    return (
      <Banner
        status="warning"
        title={failedTitle(failed.names, sso)}
        description={
          <>
            {failed.reason} They keep their access meanwhile.{' '}
            {last ? <>Last successful check: {last}.</> : 'No check has succeeded yet.'}
          </>
        }
      />
    );
  }
  return (
    <HStack gap={1} vAlign="center">
      <Text type="supporting" color="secondary">
        Last checked with {sso}: {last || 'not yet'}
      </Text>
      <InfoTip
        label={`About checks with ${sso}`}
        content={`oodi asks ${sso} about hourly whether it still admits each member. One it refuses is suspended: their tabs and connections close, and they have no access until they sign in with ${sso} again.`}
      />
    </HStack>
  );
}

type Confirm = { kind: 'disable' | 'remove'; member: MemberView };

/** Settings → Members (admins): invites, and members' roles and access. */
export function MembersSettings({ me }: { me: TeamMe }) {
  const alertWidth = useAlertWidth();
  const { busy, error, run } = useActions();
  const [members, setMembers] = useState<MemberView[]>([]);
  const [invites, setInvites] = useState<InviteView[]>([]);
  const [role, setRole] = useState<Role>('member');
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // What removing the member being confirmed affects, or why it can't say.
  // Removing waits for it: no one is removed without seeing what it does.
  const [removal, setRemoval] = useState<{ id: string; summary?: string; back?: string; error?: string } | null>(null);
  const [previews, setPreviews] = useState(0);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  useEffect(() => {
    if (confirm?.kind !== 'remove') return;
    const { id, disabled } = confirm.member;
    let current = true;
    setRemoval(null);
    call<MemberRemoval>(`/api/team/members/${id}/removal`)
      .then(
        (found) =>
          current && setRemoval({ id, summary: removalSummary(found, me.id), back: returnNote(found, disabled) }),
      )
      .catch((failure: unknown) => current && setRemoval({ id, error: message(failure) }));
    return () => {
      current = false;
    };
  }, [confirm, me.id, previews]);
  const preview = confirm?.kind === 'remove' && removal?.id === confirm.member.id ? removal : null;

  // Bumped by every request, so an older refresh's reply is dropped.
  const stamp = useRef(0);
  const fetchAll = useCallback(async () => {
    const mine = ++stamp.current;
    const [members, invites] = await Promise.all([
      call<MemberView[]>('/api/team/members'),
      call<InviteView[]>('/api/team/invites'),
    ]);
    if (mine !== stamp.current) return;
    setMembers(members);
    setInvites(invites);
    // A link that was used or revoked meanwhile is no use to show.
    setCreated((shown) => (shown && invites.some((i) => i.id === shown.invite.id) ? shown : null));
  }, []);
  const load = useCallback(() => run('load', fetchAll), [run, fetchAll]);
  const act = <T,>(name: string, action: () => Promise<T>) =>
    run(name, () => {
      stamp.current++;
      return action();
    });
  useEffect(() => {
    void load();
  }, [load]);
  // Joins and others' changes show up while this is open; quietly, and not
  // over a change of ours in flight, whose reply is newer.
  const busyNow = useRef(busy);
  busyNow.current = busy;
  useRefresh(() => {
    if (!busyNow.current) fetchAll().catch(() => {});
  });

  const invite = () =>
    act('invite', async () => {
      const result = await call<CreatedInvite>('/api/team/invites', 'POST', { role });
      setCreated(result);
      setInvites((current) => [...current, result.invite]);
    });
  const revoke = (id: string) =>
    act('revoke', async () => {
      await call(`/api/team/invites/${encodeURIComponent(id)}`, 'DELETE');
      setInvites((current) => current.filter((i) => i.id !== id));
      if (created?.invite.id === id) setCreated(null);
    });
  const change = (member: MemberView, body: { role?: Role; disabled?: boolean }) =>
    act('change', async () => {
      const changed = await call<MemberView>(`/api/team/members/${member.id}`, 'POST', body);
      setMembers((current) => current.map((m) => (m.id === changed.id ? changed : m)));
      // Their invites may have ended with their role.
      void fetchAll().catch(() => {});
    });
  const remove = (member: MemberView) =>
    act('remove', async () => {
      const removed = await call<MemberRemoval>(`/api/team/members/${member.id}`, 'DELETE');
      setArchiveError(removed.archive_error && `${member.name}’s home wasn’t archived: ${removed.archive_error}`);
      setMembers((current) => current.filter((m) => m.id !== member.id));
      // Their invites may have ended with their role.
      void fetchAll().catch(() => {});
    });

  return (
    <VStack gap={6}>
      {error && <Banner status="error" title={error} />}
      {archiveError && <Banner status="warning" title={archiveError} />}
      {!me.sso && (
        <VStack gap={3}>
          <HStack gap={1} vAlign="center">
            <Heading level={3}>Invite</Heading>
            <InfoTip
              label="About invites"
              content="An invite link works once, for 72 hours. Whoever opens it gives a name and email and creates a passkey. `oodi invite` prints one too."
            />
          </HStack>
          <HStack gap={2} vAlign="end" wrap="wrap">
            <Selector
              label="Role"
              options={ROLE_OPTIONS}
              value={role}
              onChange={(value) => setRole((value ?? 'member') as Role)}
              width={200}
            />
            <Button
              label="Create invite link"
              variant="primary"
              isLoading={busy === 'invite'}
              onClick={() => void invite()}
            />
          </HStack>
          {created && <InviteLink invite={created} />}
          {invites.length > 0 && (
            <List hasDividers edge="flush" aria-label="Pending invites">
              {invites.map((pending) => (
                <ListItem
                  key={pending.id}
                  label={`Invite for a new ${pending.role}`}
                  description={
                    <Text type="supporting" color="secondary">
                      {pending.created_by ? `From ${pending.created_by} · ` : ''}
                      expires <Timestamp value={pending.expires} format="relative" type="inherit" color="inherit" />
                    </Text>
                  }
                  endContent={
                    <IconButton
                      label="Revoke invite"
                      tooltip="Revoke"
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 />}
                      isDisabled={!!busy}
                      onClick={() => void revoke(pending.id)}
                    />
                  }
                />
              ))}
            </List>
          )}
        </VStack>
      )}

      <VStack gap={3}>
        <HStack gap={1} vAlign="center">
          <Heading level={3}>Members</Heading>
          <InfoTip
            label="About members"
            content={`Members share the server's Unix account and can read each other's files and processes; roles guard against mistakes, not malice. At least one enabled admin must remain.${
              me.sso
                ? ` New people join by signing in with ${me.sso}, which sets the role of everyone linked to it.`
                : ''
            }`}
          />
          <IconButton
            label="Refresh members"
            tooltip="Refresh"
            variant="ghost"
            size="sm"
            icon={<RefreshCw />}
            isDisabled={!!busy}
            onClick={() => void load()}
          />
        </HStack>
        {me.sso && <ProviderChecks members={members} sso={me.sso} />}
        <List hasDividers edge="flush" aria-label="Members">
          {members.map((member) => {
            const self = member.id === me.id;
            return (
              <ListItem
                key={member.id}
                data-member={member.name}
                startContent={<MemberAvatar id={member.id} name={member.name} />}
                label={
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Text>{self ? `${member.name} (you)` : member.name}</Text>
                    {member.role === 'admin' && <Badge label="Admin" variant="info" />}
                    {member.disabled && <Badge label="Disabled" variant="warning" />}
                    {member.suspended && <Badge label="Suspended" variant="warning" />}
                  </HStack>
                }
                description={
                  <Text type="supporting" color="secondary">
                    {member.email ? `${member.email} · ` : ''}
                    {member.last_sign_in !== null ? (
                      <>
                        signed in <Timestamp value={member.last_sign_in} format="auto" type="inherit" color="inherit" />
                      </>
                    ) : (
                      'never signed in'
                    )}
                    {` · ${signInMethods(member, me.sso)}`}
                  </Text>
                }
                endContent={
                  <MoreMenu
                    label={`Manage ${member.name}`}
                    size="sm"
                    isDisabled={!!busy}
                    alignment="end"
                    items={[
                      {
                        label: member.role === 'admin' ? 'Make member' : 'Make admin',
                        // The provider sets it at each sign-in and check.
                        ...(me.sso && member.linked
                          ? { isDisabled: true, description: `${me.sso} sets their role` }
                          : {
                              onClick: () =>
                                void change(member, { role: member.role === 'admin' ? 'member' : 'admin' }),
                            }),
                      },
                      member.disabled
                        ? { label: 'Enable', onClick: () => void change(member, { disabled: false }) }
                        : { label: 'Disable', onClick: () => setConfirm({ kind: 'disable', member }) },
                      { type: 'divider' },
                      {
                        label: 'Remove',
                        variant: 'destructive',
                        onClick: () => setConfirm({ kind: 'remove', member }),
                      },
                    ]}
                  />
                }
              />
            );
          })}
        </List>
      </VStack>

      <AlertDialog
        isOpen={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        width={alertWidth}
        title={confirm?.kind === 'remove' ? `Remove ${confirm.member.name}?` : `Disable ${confirm?.member.name}?`}
        description={
          confirm?.kind === 'remove'
            ? preview?.error
              ? `Couldn’t check what they own: ${preview.error}`
              : `${
                  confirm.member.passkeys ? 'Their passkeys are removed, and every' : 'Every'
                } tab and connection they opened closes. ${
                  preview?.summary ?? 'Checking what they own…'
                } ${preview?.back ?? ''}`
            : confirm
              ? disableNote(confirm.member, me.sso)
              : ''
        }
        actionLabel={confirm?.kind === 'remove' ? (preview?.error ? 'Try again' : 'Remove') : 'Disable'}
        isActionLoading={busy === 'change' || busy === 'remove' || (confirm?.kind === 'remove' && !preview)}
        onAction={() => {
          if (!confirm) return;
          if (confirm.kind === 'remove' && !preview?.summary) {
            if (preview?.error) setPreviews((n) => n + 1);
            return;
          }
          const done = confirm.kind === 'remove' ? remove(confirm.member) : change(confirm.member, { disabled: true });
          void done.then(() => setConfirm(null));
        }}
      />
    </VStack>
  );
}

function PasskeyRow({
  passkey,
  last,
  busy,
  onRename,
  onRemove,
}: {
  passkey: AccountPasskey;
  last: boolean;
  busy: boolean;
  onRename: (label: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  if (editing !== null) {
    const save = async () => {
      if (await onRename(editing)) setEditing(null);
    };
    return (
      <ListItem
        label={
          <TextInput
            label="Passkey name"
            isLabelHidden
            value={editing}
            onChange={setEditing}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void save();
              if (event.key === 'Escape') {
                event.stopPropagation();
                setEditing(null);
              }
            }}
            hasAutoFocus
          />
        }
        endContent={
          <HStack gap={1}>
            <Button label="Save" size="sm" variant="primary" isDisabled={busy} onClick={() => void save()} />
            <Button label="Cancel" size="sm" onClick={() => setEditing(null)} />
          </HStack>
        }
      />
    );
  }
  return (
    <ListItem
      label={
        <HStack gap={2} vAlign="center">
          <Text>{passkey.label}</Text>
          {passkey.current && <Badge label="This browser" />}
        </HStack>
      }
      description={
        <Text type="supporting" color="secondary">
          Added <Timestamp value={passkey.created} format="date" type="inherit" color="inherit" />
          {passkey.last_used !== null && (
            <>
              {' · last used '}
              <Timestamp value={passkey.last_used} format="auto" type="inherit" color="inherit" />
            </>
          )}
        </Text>
      }
      endContent={
        <HStack gap={1}>
          <IconButton
            label={`Rename ${passkey.label}`}
            tooltip="Rename"
            variant="ghost"
            size="sm"
            icon={<Pencil />}
            isDisabled={busy}
            onClick={() => setEditing(passkey.label)}
          />
          <IconButton
            label={`Remove ${passkey.label}`}
            tooltip={last ? 'Your last passkey can’t be removed' : 'Remove'}
            variant="ghost"
            size="sm"
            icon={<Trash2 />}
            isDisabled={busy || last}
            onClick={onRemove}
          />
        </HStack>
      }
    />
  );
}

/** One agent's setup, summed up: set up, needs setup, or not found. */
function agentState(agent: AgentSkill): { label: string; variant: 'success' | 'warning' | 'error' | 'neutral' } {
  const parts = [agent.skill, agent.context_hook, agent.status_hooks].filter((part) => part !== null);
  if (parts.some((part) => part.state === 'error')) return { label: 'Error', variant: 'error' };
  if (parts.every((part) => part.state === 'current')) return { label: 'Set up', variant: 'success' };
  if (!agent.found) return { label: 'Not found', variant: 'neutral' };
  if (parts.some((part) => part.state === 'foreign')) return { label: 'Not oodi’s', variant: 'warning' };
  return { label: 'Needs setup', variant: 'warning' };
}

/** The member's home and oodi's setup for their agents in it. */
function HomeSection({ home }: { home: string }) {
  const { busy, error, run } = useActions();
  const [setup, setSetup] = useState<AgentSetup | null>(null);
  useEffect(() => {
    void run('load', async () => setSetup(await call<AgentSetup>('/api/team/account/agents')));
  }, [run]);
  const rerun = () =>
    run('setup', async () => setSetup(await call<AgentSetup>('/api/team/account/agents/setup', 'POST')));
  return (
    <VStack gap={3} data-account-home>
      <HStack gap={1} vAlign="center">
        <Heading level={3}>Home</Heading>
        <InfoTip
          label="About your home"
          content="Your panes start with this as HOME, so agents, Git, and other tools keep your logins and settings here. Members share one Unix account, so others can still read it."
        />
      </HStack>
      {error && <Banner status="error" title={error} />}
      <Text className="btm-mono" data-home-path>
        {setup?.home ?? home}
      </Text>
      {setup && (
        <List hasDividers edge="flush" aria-label="Agent setup">
          {setup.agents.map((agent) => {
            const state = agentState(agent);
            return (
              <ListItem
                key={agent.agent}
                data-agent={agent.agent}
                label={
                  <HStack gap={2} vAlign="center">
                    <Text>{cliLabel(agent.agent)}</Text>
                    <Badge label={state.label} variant={state.variant} />
                  </HStack>
                }
              />
            );
          })}
        </List>
      )}
      <HStack gap={1} vAlign="center">
        <Button
          label="Set up agents"
          isLoading={busy === 'setup'}
          isDisabled={!!busy && busy !== 'setup'}
          onClick={() => void rerun()}
        />
        <InfoTip
          label="About agent setup"
          content="Runs oodi skill setup in your home: the hooks that report your agents' state to oodi and the oodi skill, for the agents found. Restart running agents afterward."
        />
      </HStack>
    </VStack>
  );
}

/** Settings → Account (members): name, email, home, passkeys, and signing out. */
export function AccountSettings() {
  const alertWidth = useAlertWidth();
  const { busy, error, run } = useActions();
  const [account, setAccount] = useState<Account | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [removing, setRemoving] = useState<AccountPasskey | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [linking, setLinking] = useState(false);

  // Replies update the account; the name and email draft is set only on
  // load and by a save it still matches.
  useEffect(() => {
    void run('load', async () => {
      const loaded = await call<Account>('/api/team/account');
      setAccount(loaded);
      setName(loaded.name);
      setEmail(loaded.email ?? '');
    });
  }, [run]);
  const draft = useRef({ name, email });
  draft.current = { name, email };

  if (!account) return error ? <Banner status="error" title={error} /> : null;

  const changed = name.trim() !== account.name || email.trim() !== (account.email ?? '');
  const save = () =>
    run('save', async () => {
      const sent = { name, email };
      const saved = await call<Account>('/api/team/account', 'POST', { name: name.trim(), email: email.trim() });
      setAccount(saved);
      if (draft.current.name === sent.name && draft.current.email === sent.email) {
        setName(saved.name);
        setEmail(saved.email ?? '');
      }
    });
  const add = () =>
    run('add', async () => {
      const started = await call<{ ceremony: string; options: { publicKey: Record<string, unknown> } }>(
        '/api/team/account/passkeys/start',
        'POST',
      );
      let credential;
      try {
        credential = await createPasskey(started.options.publicKey);
      } catch (failure) {
        throw new Failed(
          failure instanceof DOMException && failure.name === 'NotAllowedError'
            ? 'The passkey prompt was dismissed.'
            : message(failure),
        );
      }
      setAccount(
        await call<Account>('/api/team/account/passkeys/finish', 'POST', { ceremony: started.ceremony, credential }),
      );
    });
  const rename = async (passkey: AccountPasskey, label: string) =>
    (await run('rename', async () => {
      setAccount(
        await call<Account>(`/api/team/account/passkeys/${encodeURIComponent(passkey.id)}`, 'POST', { label }),
      );
      return true;
    })) === true;
  const remove = (passkey: AccountPasskey) =>
    run('remove', async () => {
      await call(`/api/team/account/passkeys/${encodeURIComponent(passkey.id)}`, 'DELETE');
      // This browser's own passkey: its session ended.
      if (passkey.current) location.assign(signInPath());
      else setAccount(await call<Account>('/api/team/account'));
    });
  const link = () =>
    run('link', async () => {
      const then = location.pathname + location.search + location.hash;
      const { url } = await call<{ url: string }>('/api/team/account/link', 'POST', { then });
      location.assign(url);
    });
  const signOutEverywhere = () =>
    run('sign-out', async () => {
      await call('/api/team/account/sign-out-everywhere', 'POST');
      location.assign(signInPath());
    });

  return (
    <VStack gap={6}>
      {error && <Banner status="error" title={error} />}
      <VStack gap={3}>
        <Heading level={3}>You</Heading>
        <TextInput label="Name" value={name} onChange={setName} autoComplete="name" />
        <TextInput label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" isOptional />
        <HStack>
          <Button
            label="Save"
            variant="primary"
            isLoading={busy === 'save'}
            isDisabled={!changed || !name.trim() || (!!busy && busy !== 'save')}
            onClick={() => void save()}
          />
        </HStack>
      </VStack>

      {/* Members get no homes on Windows. */}
      {account.home !== null && <HomeSection home={account.home} />}

      {account.sso && (
        <VStack gap={3}>
          <HStack gap={1} vAlign="center">
            <Heading level={3}>Company account</Heading>
            <InfoTip
              label="About your company account"
              content={`Once linked, you sign in with ${account.sso}, which also sets your role here. You keep your tasks and home.`}
            />
          </HStack>
          {account.linked ? (
            <Text>You sign in with {account.sso}.</Text>
          ) : (
            <HStack>
              <Button label={`Link ${account.sso} account`} isDisabled={!!busy} onClick={() => setLinking(true)} />
            </HStack>
          )}
        </VStack>
      )}

      {(!account.sso || account.role === 'admin') && (
        <VStack gap={3}>
          <HStack gap={1} vAlign="center">
            <Heading level={3}>Passkeys</Heading>
            <InfoTip
              label="About passkeys"
              content={
                account.sso
                  ? `Only admins have passkeys. They sign you in when ${account.sso} can't be reached. Removing one signs out the browsers that signed in with it.`
                  : 'You sign in with any of these. Removing one signs out the browsers that signed in with it.'
              }
            />
          </HStack>
          <List hasDividers edge="flush" aria-label="Your passkeys">
            {account.passkeys.map((passkey) => (
              <PasskeyRow
                key={passkey.id}
                passkey={passkey}
                last={account.passkeys.length <= 1 && !account.linked}
                busy={!!busy}
                onRename={(label) => rename(passkey, label)}
                onRemove={() => setRemoving(passkey)}
              />
            ))}
          </List>
          <HStack gap={2} wrap="wrap">
            <Button
              label="Add a passkey"
              isLoading={busy === 'add'}
              isDisabled={!!busy && busy !== 'add'}
              onClick={() => void add()}
            />
          </HStack>
        </VStack>
      )}

      <VStack gap={3}>
        <Heading level={3}>Sessions</Heading>
        <HStack gap={2} wrap="wrap">
          <Button label="Sign out" onClick={() => void signOut()} />
          <Button
            label="Sign out everywhere"
            variant="destructive"
            isDisabled={!!busy}
            onClick={() => setSigningOut(true)}
          />
        </HStack>
      </VStack>

      <AlertDialog
        isOpen={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        width={alertWidth}
        title="Remove this passkey?"
        description={`${removing?.label ?? 'It'} can no longer sign in, and browsers signed in with it are signed out.${removing?.current ? ' This browser too.' : ''}`}
        actionLabel="Remove passkey"
        isActionLoading={busy === 'remove'}
        onAction={() => removing && void remove(removing).then(() => setRemoving(null))}
      />
      <AlertDialog
        isOpen={linking}
        onOpenChange={setLinking}
        width={alertWidth}
        title={`Link your ${account.sso} account?`}
        description={`You go to ${account.sso} to sign in. From then on, it sets your role here: if your account there isn’t an admin’s, you become a member and lose your passkeys. A link can’t be undone.`}
        actionLabel="Continue"
        actionVariant="primary"
        isActionLoading={busy === 'link'}
        onAction={() => void link().then(() => setLinking(false))}
      />
      <AlertDialog
        isOpen={signingOut}
        onOpenChange={setSigningOut}
        width={alertWidth}
        title="Sign out everywhere?"
        description={`Every browser you signed in with is signed out, this one too, and their terminals close.${account.passkeys.length ? ' Your passkeys stay.' : ''}`}
        actionLabel="Sign out everywhere"
        isActionLoading={busy === 'sign-out'}
        onAction={() => void signOutEverywhere()}
      />
    </VStack>
  );
}
