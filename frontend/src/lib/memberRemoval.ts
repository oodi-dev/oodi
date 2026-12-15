import type { MemberRemoval } from '../generated/protocol';

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How a removed member could come back, and how to keep them out. */
export function returnNote(removal: MemberRemoval, disabled: boolean): string {
  if (!removal.sso) return 'Invite them again to bring them back, with a new home.';
  const back =
    'They can come back through single sign-on, as a new member with a new home, for as long as your identity provider lets them in.';
  // Disabling keeps out only an account known to be theirs.
  if (!removal.linked) return `${back} To keep them out, remove their access there.`;
  return `${back} To keep them out, ${disabled ? 'leave them disabled' : 'disable them'} instead.`;
}

/** What the remove confirmation says removing a member affects. */
export function removalSummary(removal: MemberRemoval, me: string | null): string {
  const work = [
    removal.tasks && count(removal.tasks, 'task'),
    removal.epics && count(removal.epics, 'epic'),
    removal.workspaces && count(removal.workspaces, 'workspace'),
  ].filter((part): part is string => !!part);
  const to = !removal.to ? 'the server' : removal.to.id === me ? 'you' : removal.to.name;
  const parts = [
    removal.panes
      ? `Their ${count(removal.panes, 'pane')} ${removal.panes === 1 ? 'closes' : 'close'}, running task steps included.`
      : '',
    work.length
      ? `Their ${work.join(', ').replace(/, ([^,]*)$/, ' and $1')} ${
          removal.tasks + removal.epics + removal.workspaces === 1 ? 'passes' : 'pass'
        } to ${to}.`
      : 'They own no tasks, epics, or workspaces.',
    removal.home ? 'Their home is archived, not deleted.' : '',
  ];
  return parts.filter(Boolean).join(' ');
}
