import { Avatar } from '../Avatar';
import { List, ListRow } from '../ListRow';
import photo from './photo.svg';

export default function Avatars() {
  return (
    <List aria-label="Members" divided>
      <ListRow media={<Avatar name="Ada Lovelace" />} title="Ada Lovelace" description="Initials" />
      <ListRow media={<Avatar name="Grace Hopper" src={photo} />} title="Grace Hopper" description="A photo" />
      <ListRow
        media={<Avatar name="linus" src="data:image/png;base64,broken" />}
        title="linus"
        description="A photo that doesn't load"
      />
      <ListRow
        media={<Avatar name="Edsger" src="" data-member-avatar="Edsger" />}
        title="Edsger"
        description="No photo, as an empty address"
      />
    </List>
  );
}
