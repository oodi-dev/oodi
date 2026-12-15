import type { MemberView } from '../generated/protocol';

/** How a member signs in, as Settings → Members says; `sso` names the identity provider, if any. */
export function signInMethods(member: Pick<MemberView, 'passkeys' | 'linked'>, sso: string | null): string {
  const passkeys = `${member.passkeys} ${member.passkeys === 1 ? 'passkey' : 'passkeys'}`;
  if (!sso) return passkeys;
  if (member.linked) return member.passkeys ? `${sso} and ${passkeys}` : sso;
  return member.passkeys ? `${passkeys}, not linked to ${sso}` : `not linked to ${sso}`;
}

/** What the confirmation says disabling a member does. */
export function disableNote(member: Pick<MemberView, 'linked'>, sso: string | null): string {
  const note =
    'They are signed out, every tab and connection they opened closes, and they can’t sign in until enabled again.';
  if (!sso || member.linked) return note;
  return `${note} They aren’t linked to ${sso}, so it could still let them in as a new member: remove their access there too.`;
}

export type CheckSummary = {
  /** The last successful check: of the members in `failed`, if any, the oldest. */
  at: number | null;
  /** Whom the provider gave no answer about, and why. */
  failed: { names: string[]; reason: string } | null;
};

/** The hourly checks of members with access, summed up; `null` without any the provider signs in. */
export function checkSummary(
  members: Pick<MemberView, 'name' | 'linked' | 'disabled' | 'suspended' | 'checked' | 'check_error'>[],
): CheckSummary | null {
  const checked = members.filter((member) => member.linked && !member.disabled && !member.suspended);
  if (!checked.length) return null;
  const failed = checked.filter((member) => member.check_error !== null);
  const times = (failed.length ? failed : checked).map((member) => member.checked ?? 0);
  const at = failed.length ? Math.min(...times) : Math.max(...times);
  return {
    at: at || null,
    failed: failed.length
      ? {
          names: failed.map((member) => member.name),
          reason: [...new Set(failed.map((member) => member.check_error))].join(' '),
        }
      : null,
  };
}

/** Names the members a check failed for, or counts more than two. */
export function failedTitle(names: string[], sso: string): string {
  const who = names.length > 2 ? `${names.length} members` : names.join(' and ');
  return `Couldn’t check ${who} with ${sso}`;
}
