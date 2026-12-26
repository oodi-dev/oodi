import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Ellipsis, Pencil, RefreshCw, Trash2 } from 'lucide-react';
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
import { useActions } from '../hooks/useActions';
import { useLateAnswer } from '../hooks/useLateAnswer';
import { useTeamMe } from '../hooks/useTeamMe';
import { cliLabel } from '../lib/agents';
import { removalSummary, returnNote } from '../lib/memberRemoval';
import { checkSummary, disableNote, failedTitle, signInMethods } from '../lib/memberSignIn';
import { createPasskey } from '../lib/passkeys';
import { signInPath, signOut } from '../lib/signIn';
import { call, Failed, message } from '../lib/teamApi';
import { AccessTokens } from './AccessTokens';
import type { SettingsExit } from './ConfigPage';
import { MemberAvatar } from './MemberAvatar';
import { QrCode } from '../ui/QrCode';
import { Badge } from '../ui/Badge';
import { Banner } from '../ui/Banner';
import { Button, IconButton } from '../ui/Button';
import { CopyButton } from '../ui/CopyButton';
import { ConfirmDialog } from '../ui/Dialog';
import { TextInput } from '../ui/Field';
import { InfoTip } from '../ui/InfoTip';
import { ListRow, List } from '../ui/ListRow';
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Text, Heading } from '../ui/Text';
import { Timestamp } from '../ui/Timestamp';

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

const ROLE_OPTIONS = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
] as const;

function InviteLink({ invite }: { invite: CreatedInvite }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <QrCode text={invite.url} />
      <Text className="break-all select-text" data-invite-link variant="code">
        {invite.url}
      </Text>
      <CopyButton label="Copy link" text={invite.url} showLabel />
      <Text color="secondary">
        Send it to the new {invite.invite.role}. It works once and expires{' '}
        <Timestamp value={invite.invite.expires} format="relative" />; it won&apos;t be shown again.
      </Text>
    </div>
  );
}

/** When the identity provider was last asked about the members, and what went wrong if it didn't answer. */
function ProviderChecks({ members, sso }: { members: MemberView[]; sso: string }) {
  const summary = checkSummary(members);
  if (!summary) return null;
  const { at, failed } = summary;
  const last = at !== null && <Timestamp value={at} format="auto" />;
  if (failed) {
    return (
      <Banner status="warning" title={failedTitle(failed.names, sso)}>
        {failed.reason} They keep their access meanwhile.{' '}
        {last ? <>Last successful check: {last}.</> : 'No check has succeeded yet.'}
      </Banner>
    );
  }
  return (
    <div className="flex items-center gap-1">
      <Text variant="supporting">
        Last checked with {sso}: {last || 'not yet'}
      </Text>
      <InfoTip
        label={`About checks with ${sso}`}
      >{`oodi asks ${sso} about hourly whether it still admits each member. One it refuses is suspended: their tabs and connections close, and they have no access until they sign in with ${sso} again.`}</InfoTip>
    </div>
  );
}

type Confirm = { kind: 'disable' | 'remove'; member: MemberView };

/** Settings → Members (admins): invites, and members' roles and access. */
export function MembersSettings({ me }: { me: TeamMe }) {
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
  const sending = useLateAnswer(true);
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
  const load = useCallback(() => run('load', null, fetchAll), [run, fetchAll]);
  const act = <T,>(name: string, what: string, action: () => Promise<T>) =>
    run(name, what, () => {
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
    act('invite', 'create an invite', async () => {
      const result = await call<CreatedInvite>('/api/team/invites', 'POST', { role });
      setCreated(result);
      setInvites((current) => [...current, result.invite]);
    });
  const revoke = (id: string) =>
    act('revoke', 'revoke the invite', async () => {
      await call(`/api/team/invites/${encodeURIComponent(id)}`, 'DELETE');
      setInvites((current) => current.filter((i) => i.id !== id));
      if (created?.invite.id === id) setCreated(null);
    });
  const change = (member: MemberView, body: { role?: Role; disabled?: boolean }) =>
    act('change', `change ${member.name}’s access`, async () => {
      const changed = await call<MemberView>(`/api/team/members/${member.id}`, 'POST', body);
      setMembers((current) => current.map((m) => (m.id === changed.id ? changed : m)));
      // Their invites may have ended with their role.
      void fetchAll().catch(() => {});
    });
  const remove = (member: MemberView) =>
    act('remove', `remove ${member.name}`, async () => {
      const late = sending(`archive ${member.name}’s home`);
      const { archive_error } = await call<MemberRemoval>(`/api/team/members/${member.id}`, 'DELETE');
      if (!late(archive_error))
        setArchiveError(archive_error && `${member.name}’s home wasn’t archived: ${archive_error}`);
      setMembers((current) => current.filter((m) => m.id !== member.id));
      // Their invites may have ended with their role.
      void fetchAll().catch(() => {});
    });

  return (
    <div className="flex flex-col gap-6">
      {error && <Banner status="error" title={error} role="alert" />}
      {archiveError && <Banner status="warning" title={archiveError} />}
      {!me.sso && (
        <div className="flex flex-col gap-3 phone:gap-6">
          <div className="flex items-center gap-1">
            <Heading level={3}>Invite</Heading>
            <InfoTip label="About invites">
              An invite link works once, for 72 hours. Whoever opens it gives a name and email and creates a passkey.
              `oodi invite` prints one too.
            </InfoTip>
          </div>
          <div className="flex items-end flex-wrap gap-3">
            <SegmentedControl
              label="Role"
              options={ROLE_OPTIONS}
              value={role}
              onChange={setRole}
              tip="Admins also invite and manage members, and upgrade the server."
            />
            <Button
              className="pointer-coarse:min-h-11"
              variant="primary"
              onClick={() => void invite()}
              loading={busy === 'invite'}
            >
              Create invite link
            </Button>
          </div>
          {created && <InviteLink invite={created} />}
          {invites.length > 0 && (
            <List aria-label="Pending invites" divided>
              {invites.map((pending) => (
                <ListRow
                  key={pending.id}
                  description={
                    <Text variant="supporting">
                      {pending.created_by ? `From ${pending.created_by} · ` : ''}
                      expires <Timestamp value={pending.expires} format="relative" />
                    </Text>
                  }
                  title={`Invite for a new ${pending.role}`}
                  actions={
                    <IconButton
                      label="Revoke invite"
                      tooltip="Revoke"
                      size="sm"
                      icon={<Trash2 />}
                      onClick={() => void revoke(pending.id)}
                      disabled={!!busy}
                    />
                  }
                />
              ))}
            </List>
          )}
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-1">
          <Heading level={3}>Members</Heading>
          <InfoTip label="About members">{`Members share the server's Unix account and can read each other's files and processes; roles guard against mistakes, not malice. At least one enabled admin must remain.${
            me.sso ? ` New people join by signing in with ${me.sso}, which sets the role of everyone linked to it.` : ''
          }`}</InfoTip>
          <IconButton
            label="Refresh members"
            tooltip="Refresh"
            size="sm"
            icon={<RefreshCw />}
            onClick={() => void load()}
            disabled={!!busy}
          />
        </div>
        {me.sso && <ProviderChecks members={members} sso={me.sso} />}
        <List aria-label="Members" divided>
          {members.map((member) => {
            const self = member.id === me.id;
            const managed = !!me.sso && member.linked;
            const label = `Manage ${member.name}`;
            return (
              <ListRow
                className="wrap-anywhere"
                key={member.id}
                data-member={member.name}
                description={
                  <Text variant="supporting">
                    {member.email ? `${member.email} · ` : ''}
                    {member.last_sign_in !== null ? (
                      <>
                        signed in <Timestamp value={member.last_sign_in} format="auto" />
                      </>
                    ) : (
                      'never signed in'
                    )}
                    {` · ${signInMethods(member, me.sso)}`}
                  </Text>
                }
                title={
                  <div className="flex items-center flex-wrap gap-2">
                    <Text>{self ? `${member.name} (you)` : member.name}</Text>
                    {member.role === 'admin' && <Badge variant="blue">Admin</Badge>}
                    {member.disabled && <Badge variant="warning">Disabled</Badge>}
                    {member.suspended && <Badge variant="warning">Suspended</Badge>}
                  </div>
                }
                actions={
                  <Menu
                    label={label}
                    align="end"
                    trigger={<IconButton label={label} icon={<Ellipsis />} size="sm" disabled={!!busy} />}
                  >
                    <MenuItem
                      disabled={managed}
                      description={managed ? `${me.sso} sets their role` : undefined}
                      onClick={() => void change(member, { role: member.role === 'admin' ? 'member' : 'admin' })}
                    >
                      {member.role === 'admin' ? 'Make member' : 'Make admin'}
                    </MenuItem>
                    {member.disabled ? (
                      <MenuItem onClick={() => void change(member, { disabled: false })}>Enable</MenuItem>
                    ) : (
                      <MenuItem onClick={() => setConfirm({ kind: 'disable', member })}>Disable</MenuItem>
                    )}
                    <MenuSeparator />
                    <MenuItem destructive onClick={() => setConfirm({ kind: 'remove', member })}>
                      Remove
                    </MenuItem>
                  </Menu>
                }
                media={<MemberAvatar id={member.id} name={member.name} />}
              />
            );
          })}
        </List>
      </div>

      <ConfirmDialog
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
        open={confirm !== null}
        loading={busy === 'change' || busy === 'remove' || (confirm?.kind === 'remove' && !preview)}
        action={confirm?.kind === 'remove' ? (preview?.error ? 'Try again' : 'Remove') : 'Disable'}
        onConfirm={() => {
          if (!confirm) return;
          if (confirm.kind === 'remove' && !preview?.summary) {
            if (preview?.error) setPreviews((n) => n + 1);
            return;
          }
          const done = confirm.kind === 'remove' ? remove(confirm.member) : change(confirm.member, { disabled: true });
          void done.then(() => setConfirm(null));
        }}
        onClose={() => setConfirm(null)}
      />
    </div>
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
  const rename = useRef<HTMLButtonElement>(null);
  if (editing !== null) {
    const finish = () => {
      // While saving, the user can keep typing or move to another field.
      flushSync(() => setEditing((current) => (current === editing ? null : current)));
      if (document.activeElement === document.body) rename.current?.focus();
    };
    const save = async () => {
      if (await onRename(editing)) finish();
    };
    return (
      <ListRow
        wrap
        title={
          <TextInput
            label="Passkey name"
            value={editing}
            onChange={setEditing}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void save();
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                finish();
              }
            }}
            hideLabel
            autoFocus
          />
        }
        actions={
          <div className="flex gap-1">
            <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy}>
              Save
            </Button>
            <Button size="sm" onClick={finish}>
              Cancel
            </Button>
          </div>
        }
      />
    );
  }
  return (
    <ListRow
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
      title={
        <div className="flex flex-wrap items-center gap-2">
          <Text className="wrap-anywhere">{passkey.label}</Text>
          {passkey.current && <Badge>This browser</Badge>}
        </div>
      }
      actions={
        <div className="flex gap-1">
          <IconButton
            ref={rename}
            label={`Rename ${passkey.label}`}
            tooltip="Rename"
            size="sm"
            icon={<Pencil />}
            onClick={() => setEditing(passkey.label)}
            disabled={busy}
          />
          <IconButton
            label={`Remove ${passkey.label}`}
            tooltip={last ? 'Your last passkey can’t be removed' : 'Remove'}
            size="sm"
            icon={<Trash2 />}
            onClick={onRemove}
            disabled={busy || last}
          />
        </div>
      }
    />
  );
}

/** One agent's setup, summed up: set up, needs setup, or not found. A `variant` marks one to act on. */
function agentState(agent: AgentSkill): { label: string; variant?: 'warning' | 'error' } {
  const parts = [agent.skill, agent.context_hook, agent.status_hooks].filter((part) => part !== null);
  if (parts.some((part) => part.state === 'error')) return { label: 'Error', variant: 'error' };
  if (parts.every((part) => part.state === 'current')) return { label: 'Set up' };
  if (!agent.found) return { label: 'Not found' };
  if (parts.some((part) => part.state === 'foreign')) return { label: 'Not oodi’s', variant: 'warning' };
  return { label: 'Needs setup', variant: 'warning' };
}

/** The member's home and oodi's setup for their agents in it. */
function HomeSection({ home }: { home: string }) {
  const { busy, error, run } = useActions();
  const [setup, setSetup] = useState<AgentSetup | null>(null);
  useEffect(() => {
    void run('load', null, async () => setSetup(await call<AgentSetup>('/api/team/account/agents')));
  }, [run]);
  const rerun = () =>
    run('setup', 'set up your agents', async () =>
      setSetup(await call<AgentSetup>('/api/team/account/agents/setup', 'POST')),
    );
  return (
    <div data-account-home className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <Heading level={3}>Home</Heading>
        <InfoTip label="About your home">
          Your panes start with this as HOME, so agents, Git, and other tools keep your logins and settings here.
          Members share one Unix account, so others can still read it.
        </InfoTip>
      </div>
      {error && <Banner status="error" title={error} role="alert" />}
      <Text mono className="wrap-anywhere" data-home-path>
        {setup?.home ?? home}
      </Text>
      {setup && (
        <List aria-label="Agent setup" divided>
          {setup.agents.map((agent) => {
            const state = agentState(agent);
            return (
              <ListRow
                key={agent.agent}
                data-agent={agent.agent}
                title={
                  <div className="flex items-center gap-2">
                    <Text>{cliLabel(agent.agent)}</Text>
                    {state.variant ? (
                      <Badge variant={state.variant}>{state.label}</Badge>
                    ) : (
                      <Text variant="supporting">{state.label}</Text>
                    )}
                  </div>
                }
              />
            );
          })}
        </List>
      )}
      <div className="flex items-center gap-1">
        <Button onClick={() => void rerun()} disabled={!!busy && busy !== 'setup'} loading={busy === 'setup'}>
          Set up agents
        </Button>
        <InfoTip label="About agent setup">
          Runs oodi skill setup in your home: the hooks that report your agents' state to oodi and the oodi skill, for
          the agents found. Restart running agents afterward.
        </InfoTip>
      </div>
    </div>
  );
}

/** Keep profile edits while another section or search result is showing. */
export function useAccountForm() {
  // Whether the section shows, which can go while this stays.
  const [shown, setShown] = useState(false);
  const actions = useActions(shown);
  const [account, setAccount] = useState<Account | null>(null);
  type Field = 'name' | 'email';
  const [draft, setDraft] = useState<Partial<Record<Field, string>>>({});
  const name = draft.name ?? account?.name ?? '';
  const email = draft.email ?? account?.email ?? '';
  const nameChanged = !!account && name.trim() !== account.name;
  const emailChanged = !!account && email.trim() !== (account.email ?? '');
  // Keep untouched fields live when Account reloads. During Save even a
  // return to the old value can be a new edit.
  const edit = (field: Field, value: string) =>
    setDraft((current) => ({
      ...current,
      [field]: actions.busy !== 'save' && value === (account?.[field] ?? '') ? undefined : value,
    }));
  const save = () =>
    actions.run('save', 'save your profile', async () => {
      const saved = await call<Account>('/api/team/account', 'POST', {
        name: nameChanged ? name.trim() : undefined,
        email: emailChanged ? email.trim() : undefined,
      });
      setAccount(saved);
      setDraft((current) => ({
        name: current.name === draft.name ? undefined : current.name,
        email: current.email === draft.email ? undefined : current.email,
      }));
    });
  return { ...actions, setShown, account, setAccount, name, email, edit, changed: nameChanged || emailChanged, save };
}

/** Settings → Account (members): name, email, home, passkeys, access tokens, and signing out. */
export function AccountSettings({ form, exit }: { form: ReturnType<typeof useAccountForm>; exit: SettingsExit }) {
  const { busy, error, run, setShown, account, setAccount, name, email, edit, changed, save } = form;
  const me = useTeamMe();
  const [removing, setRemoving] = useState<AccountPasskey | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [linking, setLinking] = useState(false);
  useEffect(() => {
    setShown(true);
    return () => setShown(false);
  }, [setShown]);

  useEffect(() => {
    void run('load', null, async () => setAccount(await call<Account>('/api/team/account')));
  }, [run, setAccount, me?.name, me?.email]);

  if (!account) return error ? <Banner status="error" title={error} role="alert" /> : null;
  const add = () =>
    run('add', 'add a passkey', async () => {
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
    (await run('rename', 'rename the passkey', async () => {
      setAccount(
        await call<Account>(`/api/team/account/passkeys/${encodeURIComponent(passkey.id)}`, 'POST', { label }),
      );
      return true;
    })) === true;
  const remove = (passkey: AccountPasskey) =>
    run('remove', 'remove the passkey', async () => {
      await call(`/api/team/account/passkeys/${encodeURIComponent(passkey.id)}`, 'DELETE');
      // This browser's own passkey: its session ended.
      if (passkey.current) location.assign(signInPath());
      else setAccount(await call<Account>('/api/team/account'));
    });
  const link = () =>
    run('link', `link your ${account.sso} account`, async () => {
      const then = location.pathname + location.search + location.hash;
      const { url } = await call<{ url: string }>('/api/team/account/link', 'POST', { then });
      location.assign(url);
    });
  const signOutEverywhere = () =>
    run('sign-out', 'sign out everywhere', async () => {
      await call('/api/team/account/sign-out-everywhere', 'POST');
      location.assign(signInPath());
    });

  return (
    <div className="flex flex-col gap-6">
      {error && <Banner status="error" title={error} role="alert" />}
      <div className="flex flex-col gap-3">
        <Heading level={3}>You</Heading>
        <TextInput label="Name" value={name} onChange={(value) => edit('name', value)} autoComplete="name" />
        <TextInput
          label="Email"
          type="email"
          value={email}
          onChange={(value) => edit('email', value)}
          autoComplete="email"
          optional
        />
        <div className="flex">
          <Button
            variant="primary"
            onClick={() => void save()}
            disabled={!changed || !name.trim() || (!!busy && busy !== 'save')}
            loading={busy === 'save'}
          >
            Save
          </Button>
        </div>
      </div>

      {/* Members get no homes on Windows. */}
      {account.home !== null && <HomeSection home={account.home} />}

      {account.sso && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-1">
            <Heading level={3}>Company account</Heading>
            <InfoTip label="About your company account">{`Once linked, you sign in with ${account.sso}, which also sets your role here. You keep your tasks and home.`}</InfoTip>
          </div>
          {account.linked ? (
            <Text>You sign in with {account.sso}.</Text>
          ) : (
            <div className="flex">
              <Button onClick={() => setLinking(true)} disabled={!!busy}>{`Link ${account.sso} account`}</Button>
            </div>
          )}
        </div>
      )}

      {(!account.sso || account.role === 'admin') && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-1">
            <Heading level={3}>Passkeys</Heading>
            <InfoTip label="About passkeys">
              {account.sso
                ? `Only admins have passkeys. They sign you in when ${account.sso} can't be reached. Removing one signs out the browsers that signed in with it.`
                : 'You sign in with any of these. Removing one signs out the browsers that signed in with it.'}
            </InfoTip>
          </div>
          <List aria-label="Your passkeys" divided>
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
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => void add()} disabled={!!busy && busy !== 'add'} loading={busy === 'add'}>
              Add a passkey
            </Button>
          </div>
        </div>
      )}

      <AccessTokens />

      <div className="flex flex-col gap-3">
        <Heading level={3}>Sessions</Heading>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => exit.requestClose(signOut, 'Discard and sign out')}>Sign out</Button>
          <Button variant="destructive" onClick={() => setSigningOut(true)} disabled={!!busy}>
            Sign out everywhere
          </Button>
        </div>
      </div>

      <ConfirmDialog
        title="Remove this passkey?"
        description={`${removing?.label ?? 'It'} can no longer sign in, and browsers signed in with it are signed out.${removing?.current ? ' This browser too.' + exit.warning : ''}`}
        open={removing !== null}
        loading={busy === 'remove'}
        action="Remove passkey"
        onConfirm={() => removing && void remove(removing).then(() => setRemoving(null))}
        onClose={() => setRemoving(null)}
      />
      <ConfirmDialog
        title={`Link your ${account.sso} account?`}
        description={`You go to ${account.sso} to sign in. From then on, it sets your role here: if your account there isn’t an admin’s, you become a member and lose your passkeys. A link can’t be undone.${exit.warning}`}
        open={linking}
        loading={busy === 'link'}
        action="Continue"
        onConfirm={() => void link().then(() => setLinking(false))}
        harmless
        onClose={() => setLinking(false)}
      />
      <ConfirmDialog
        title="Sign out everywhere?"
        description={`Every browser you signed in with is signed out, this one too, and their terminals close.${account.passkeys.length ? ' Your passkeys stay.' : ''}${account.sso ? ` Your access tokens aren’t revoked, but if ${account.sso} gave oodi no way to check on you, they stop working until you sign in again.` : ' Your access tokens keep working.'}${exit.warning}`}
        open={signingOut}
        loading={busy === 'sign-out'}
        action="Sign out everywhere"
        onConfirm={() => void signOutEverywhere()}
        onClose={() => setSigningOut(false)}
      />
    </div>
  );
}
