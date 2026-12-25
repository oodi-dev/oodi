import { Info, Plus, Settings2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTeamMe } from '../../hooks/useTeamMe';
import { PAGES, PAGE_TITLES, pagePath } from '../../lib/views';
import { useStore } from '../../state/store';
import { ListRow } from '../../ui/ListRow';
import { Text } from '../../ui/Text';
import { AccountMenu } from '../AccountMenu';
import { PAGE_ICONS, usePageCounts } from '../AppNav';
import { usePhoneBar } from './PhoneBar';
import { PhonePage, PhoneSection } from './PhonePage';

/** What the overview has no room for. T470 fills it in. */
export function PhoneMore() {
  const navigate = useNavigate();
  const counts = usePageCounts();
  const me = useTeamMe();
  const update = useStore((s) => s.updateStatus);
  const { setNewRequested, setSettingsOpen, setOverlay } = useStore.getState();
  return (
    <PhonePage place={{ title: 'More' }} bar={usePhoneBar()}>
      {me?.id && (
        <div className="flex shrink-0">
          <AccountMenu me={me} closeSurfaces={() => {}} />
        </div>
      )}
      <PhoneSection title="Lists">
        {PAGES.map((page) => {
          const Icon = PAGE_ICONS[page];
          return (
            <ListRow
              key={page}
              media={<Icon aria-hidden className="size-4" />}
              title={PAGE_TITLES[page]}
              meta={!!counts[page] && <Text variant="supporting">{counts[page]}</Text>}
              onClick={() => navigate(pagePath(page))}
            />
          );
        })}
      </PhoneSection>
      <PhoneSection title="oodi">
        <ListRow
          media={<Plus aria-hidden className="size-4" />}
          title="New task"
          onClick={() => {
            // The page has the dialog.
            setNewRequested({ kind: 'task' });
            navigate(pagePath('tasks'));
          }}
        />
        <ListRow
          media={<Settings2 aria-hidden className="size-4" />}
          title="Settings"
          onClick={() => setSettingsOpen(true)}
        />
        <ListRow
          media={<Info aria-hidden className="size-4" />}
          title="About oodi"
          description={update?.state === 'available' ? `${update.latest} is available` : undefined}
          onClick={() => setOverlay({ mode: 'info', title: 'About oodi' })}
        />
      </PhoneSection>
      <Text variant="supporting" as="p" className="px-1">
        Editors, splits, and key bindings are on a computer.
      </Text>
    </PhonePage>
  );
}
