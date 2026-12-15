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
