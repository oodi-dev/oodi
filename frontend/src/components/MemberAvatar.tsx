import { Avatar } from '@astryxdesign/core/Avatar';
import { useStore } from '../state/store';

/**
 * A member's photo, or their initials. Decorative: their name is always beside
 * it, or names the control it is in.
 */
export function MemberAvatar({ id, name }: { id: string | null; name: string }) {
  const photo = useStore((s) => (id ? s.memberPhotos.get(id) : undefined));
  return (
    <Avatar
      name={name}
      // The version makes a new photo load.
      src={photo && `/api/team/members/${id}/avatar?v=${photo}`}
      size="sm"
      tooltip={false}
      aria-hidden
      data-member-avatar
    />
  );
}
