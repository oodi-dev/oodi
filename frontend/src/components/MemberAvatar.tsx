import { Avatar } from '@astryxdesign/core/Avatar';

/** A member's initials. Decorative: their name is always beside it, or names the control it is in. */
export function MemberAvatar({ name }: { name: string }) {
  return <Avatar name={name} size="sm" tooltip={false} aria-hidden data-member-avatar />;
}
