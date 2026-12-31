import { ChartNoAxesCombined, ChevronRight, Info, Settings2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTeamMe } from '../../hooks/useTeamMe';
import { pagePath } from '../../lib/views';
import { useStore } from '../../state/store';
import { Card } from '../../ui/Card';
import { List, ListRow } from '../../ui/ListRow';
import { Text } from '../../ui/Text';
import { AccountMenu } from '../AccountMenu';
import { usePhoneBar } from './PhoneBar';
import { PhonePage } from './PhonePage';

const next = <ChevronRight aria-hidden className="size-4" />;

export function PhoneMore() {
  const navigate = useNavigate();
  const me = useTeamMe();
  const update = useStore((s) => s.updateStatus);
  const { setSettingsOpen, setOverlay } = useStore.getState();
  const row = (title: string, icon: ReactNode, onClick: () => void, description?: string) => (
    <ListRow media={icon} title={title} description={description} meta={next} onClick={onClick} />
  );
  return (
    <PhonePage place={{ title: 'More' }} bar={usePhoneBar()}>
      <Card className="p-1">
        <List aria-label="oodi">
          {row('Usage and limits', <ChartNoAxesCombined aria-hidden className="size-4" />, () =>
            navigate(pagePath('usage')),
          )}
          {row('Settings', <Settings2 aria-hidden className="size-4" />, () => setSettingsOpen(true))}
          {row(
            'About oodi',
            <Info aria-hidden className="size-4" />,
            () => setOverlay({ mode: 'info', title: 'About oodi' }),
            update?.state === 'available' ? `${update.latest} is available` : undefined,
          )}
          {me?.id && (
            <li className="flex">
              <AccountMenu me={me} closeSurfaces={() => {}} />
            </li>
          )}
        </List>
      </Card>
      <Text variant="supporting" as="p" className="px-1" data-phone-computer>
        Use a computer or tablet for editors, files, Git, the browser, splitting or closing panes, the timeline,
        Resources, and key bindings.
      </Text>
    </PhonePage>
  );
}
